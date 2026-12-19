// Bounded structural diff between two animator documents.
//
// `animator_apply { preview: true }` proposes a command or an atomic batch and
// answers with this diff instead of committing it. The diff is a pure function
// of two plain JSON values (the shape `animator.snapshot_json()` returns), so it
// knows nothing about commands, revisions or history and cannot drift from the
// validation the real store performs: the store applies the same payload to a
// throwaway copy and this module only describes the difference.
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
// reports that a bound was hit, so a client never reads a partial list as the
// complete one.

/** Diff bounds applied when a caller does not override them. */
export const PREVIEW_LIMITS = Object.freeze({
  max_changes: 32,
  max_value_chars: 120,
  max_nodes: 20000,
  max_depth: 16,
});

/** Document fields that give an array item a stable address, in priority order. */
const ALIGN_FIELDS = Object.freeze(["id", "node", "time_s"]);

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Escape one JSON Pointer segment (RFC 6901). */
function pointerSegment(value) {
  return String(value).replace(/~/g, "~0").replace(/\//g, "~1");
}

/** Render one changed value as bounded JSON text. */
function render(value, maxChars) {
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
 * compared as one value. A stopped scan therefore reports that something inside
 * the subtree differs rather than answering "no changes" for a region it never
 * examined.
 */
function sameSubtree(first, second) {
  if (Object.is(first, second)) return true;
  if (first === null || second === null) return false;
  if (typeof first !== "object" || typeof second !== "object") return false;
  if (Array.isArray(first) !== Array.isArray(second)) return false;
  if (Array.isArray(first)) {
    if (first.length !== second.length) return false;
    return first.every((entry, index) => sameSubtree(entry, second[index]));
  }
  const keys = Object.keys(first);
  if (keys.length !== Object.keys(second).length) return false;
  return keys.every((key) => Object.hasOwn(second, key) && sameSubtree(first[key], second[key]));
}

/**
 * The address value of one array item, or `null` when it is not addressable.
 *
 * Only own scalar fields count: a nested object or an absent field never
 * becomes a key.
 */
function addressOf(item, field) {
  if (!isPlainObject(item) || !Object.hasOwn(item, field)) return null;
  const value = item[field];
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return null;
}

/** Every address of one side, or `null` when this field cannot address the array. */
function addressesOf(items, field) {
  const seen = new Set();
  const order = [];
  for (const item of items) {
    const address = addressOf(item, field);
    if (address === null || seen.has(address)) return null;
    seen.add(address);
    order.push(address);
  }
  return order;
}

/**
 * Choose how two arrays are compared.
 *
 * @returns {{mode: "key", field: string, before: string[], after: string[]}|{mode: "index"}}
 *   Key alignment with both address orders, or positional comparison.
 */
function alignment(before, after) {
  for (const field of ALIGN_FIELDS) {
    const beforeKeys = addressesOf(before, field);
    if (beforeKeys === null) continue;
    const afterKeys = addressesOf(after, field);
    if (afterKeys === null) continue;
    return { mode: "key", field, before: beforeKeys, after: afterKeys };
  }
  return { mode: "index" };
}

/**
 * Describe the difference between two documents, bounded.
 *
 * @param {unknown} before Document value before the proposed batch.
 * @param {unknown} after Document value after the proposed batch.
 * @param {Partial<typeof PREVIEW_LIMITS>} [limits] Bound overrides.
 * @returns {{changes: Array<{path: string, change: string, before?: string, after?: string}>, change_count: number, truncated: boolean}}
 *   Bounded change list, the number of differences seen, and whether a bound cut
 *   the list or the traversal short.
 */
export function diffDocuments(before, after, limits = {}) {
  const options = { ...PREVIEW_LIMITS, ...limits };
  const changes = [];
  let changeCount = 0;
  let visited = 0;
  let truncated = false;

  function record(path, change, beforeValue, afterValue) {
    changeCount += 1;
    if (changes.length >= options.max_changes) {
      truncated = true;
      return;
    }
    const entry = { path, change };
    if (change !== "added") entry.before = render(beforeValue, options.max_value_chars);
    if (change !== "removed") entry.after = render(afterValue, options.max_value_chars);
    changes.push(entry);
  }

  /** Record one difference whose inner detail a bound left unexamined. */
  function recordCoarse(path, beforeValue, afterValue) {
    record(path, "changed", beforeValue, afterValue);
    const entry = changes[changes.length - 1];
    if (entry !== undefined && entry.path === path) entry.detail = "coarse";
  }

  /** Visit one pair; `path` is the JSON Pointer of the value being compared. */
  function visit(beforeValue, afterValue, path, depth) {
    visited += 1;
    if (visited > options.max_nodes) {
      // A bound, not a difference. The remaining subtree is compared as one
      // value instead of being walked, so a large document still reports the
      // difference a stopped scan would otherwise hide, at coarse detail.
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
      visitArray(beforeValue, afterValue, path, depth);
      return;
    }
    visitObject(beforeValue, afterValue, path, depth);
  }

  function visitObject(beforeValue, afterValue, path, depth) {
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

  function visitArray(beforeValue, afterValue, path, depth) {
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
    const afterByKey = new Map();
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

/** Decode one JSON Pointer segment (RFC 6901). */
function pointerValue(segment) {
  return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** Bounded channel label of one changed path inside a clip. */
function channelOf(segments) {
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

/** One finite time from a pointer segment, or `null`. */
function timeValue(segment) {
  if (segment === undefined || segment === "") return null;
  const value = Number(segment);
  return Number.isFinite(value) ? value : null;
}

/**
 * Summarise a bounded document diff by changed node ids and affected clip time
 * ranges, so a caller does not need the whole documents.
 *
 * Node ids come from the skeleton, pose entries and transform tracks. Clip
 * times come from the `time_s` keys of transform, attachment, draw-order,
 * influence and mesh-deform tracks and from event entries. A clip that changed
 * without a timestamped key reports `null` times; that whole-track case is
 * still listed with its change count.
 *
 * @param {{changes: Array<{path: string}>, truncated?: boolean}} diff Bounded diff.
 * @param {Partial<typeof COMPARE_LIMITS>} [limits] Summary bounds.
 * @returns {{changed_node_ids: string[], clips: Array<{clip: string, first_time_s: number|null, last_time_s: number|null, change_count: number, node_ids: string[]}>, truncated: boolean}}
 *   Node ids in first-seen order, one entry per affected clip, and whether a
 *   diff or summary bound was hit.
 */
export function summarizeDocumentDiff(diff, limits = {}) {
  const options = { ...COMPARE_LIMITS, ...limits };
  const nodeIds = [];
  const nodeSeen = new Set();
  const clips = new Map();
  let truncated = diff.truncated === true;

  const addNode = (id) => {
    if (nodeSeen.has(id)) return;
    if (nodeIds.length >= options.max_node_ids) {
      truncated = true;
      return;
    }
    nodeSeen.add(id);
    nodeIds.push(id);
  };

  const clipAt = (clip) => {
    const existing = clips.get(clip);
    if (existing !== undefined) return existing;
    if (clips.size >= options.max_clips) {
      truncated = true;
      return null;
    }
    const summary = {
      clip,
      first: null,
      last: null,
      count: 0,
      nodes: [],
      nodeSeen: new Set(),
      channels: [],
      channelSeen: new Set(),
      detail: [],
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


    let node = null;
    let time = null;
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

/** Bounds applied to a two-variant sampled comparison. */
export const VARIANT_LIMITS = Object.freeze({
  max_times: 16,
  max_nodes: 32,
  max_slots: 16,
  max_field_differences: 64,
});

/** Local channel fields compared on every sampled node, in a fixed order. */
const NODE_FIELDS = Object.freeze([
  "rotation_rad",
  "scale.x",
  "scale.y",
  "translation.x",
  "translation.y",
]);

/** Effective slot state fields compared on every sampled slot. */
const SLOT_FIELDS = Object.freeze(["attachment_id", "blend_mode", "draw_order", "visible"]);

/** World matrix fields, compared as one flag rather than as six numbers. */
const WORLD_FIELDS = Object.freeze(["m11", "m12", "m21", "m22", "tx", "ty"]);

/** Local channel values of one sampled node, keyed like `NODE_FIELDS`. */
function nodeChannels(node) {
  const local = isPlainObject(node?.local) ? node.local : {};
  const translation = isPlainObject(local.translation) ? local.translation : {};
  const scale = isPlainObject(local.scale) ? local.scale : {};
  return {
    rotation_rad: local.rotation_rad,
    "scale.x": scale.x,
    "scale.y": scale.y,
    "translation.x": translation.x,
    "translation.y": translation.y,
  };
}

/**
 * Effective state of one sampled slot, keyed like `SLOT_FIELDS`.
 *
 * `blend_mode` is omitted from a sample when it is `normal`, so the comparison
 * reads the absence as that default instead of reporting a change to nothing.
 */
function slotChannels(slot) {
  return {
    attachment_id: slot?.attachment_id ?? null,
    blend_mode: slot?.blend_mode ?? "normal",
    draw_order: slot?.draw_order ?? null,
    visible: slot?.visible ?? null,
  };
}

/** Whether two channel values are the same scalar, `null` included. */
const sameValue = (left, right) => Object.is(left ?? null, right ?? null);

/** Whether the two proposals' world matrices differ. */
function worldChanged(first, second) {
  const world = (node) => WORLD_FIELDS.map((name) => node?.world?.[name] ?? null);
  const left = world(first);
  const right = world(second);
  return WORLD_FIELDS.some((_, index) => !Object.is(left[index], right[index]));
}

/**
 * Compare one sampled time across the original document and two proposals.
 *
 * Only the two proposals drive what is listed: a channel is reported when the
 * sampled values differ between them, and each entry carries the original value
 * as context, so a reader sees what both proposals started from. `nodes` and
 * `slots` therefore stay empty when two proposals sample the same pose, however
 * far that pose is from the original, and an unchanged rig costs nothing. Node
 * entries without fields but with `world_changed` are children one proposal
 * moved through an edited ancestor. An id one proposal dropped or added is
 * reported with `null` on the missing side.
 *
 * @param {{nodes?: object[], slots?: object[]}} original Sample of the original document.
 * @param {{nodes?: object[], slots?: object[]}} first Sample of the first proposal.
 * @param {{nodes?: object[], slots?: object[]}} second Sample of the second proposal.
 * @param {Partial<typeof VARIANT_LIMITS>} [limits] Bound overrides.
 * @returns {{nodes: Array<{node: string, world_changed: boolean, fields: Array<{field: string, original: unknown, first: unknown, second: unknown}>}>, slots: Array<{slot: string, fields: Array<{field: string, original: unknown, first: unknown, second: unknown}>}>, difference_count: number, truncated: boolean}}
 *   Differing entries of one sampled time, the number of fields where the two
 *   proposals disagree and whether a bound cut the list or the traversal short.
 */
export function compareSample(original, first, second, limits = {}) {
  const options = { ...VARIANT_LIMITS, ...limits };
  const nodes = [];
  const slots = [];
  let differenceCount = 0;
  let listed = 0;
  let truncated = false;

  const recordField = (field, values) => {
    differenceCount += 1;
    if (listed >= options.max_field_differences) {
      truncated = true;
      return null;
    }
    listed += 1;
    return { field, original: values[0] ?? null, first: values[1] ?? null, second: values[2] ?? null };
  };

  const byId = (sample) => {
    const map = new Map();
    for (const item of sample?.nodes ?? []) {
      const id = typeof item?.id === "string" ? item.id : null;
      if (id !== null) map.set(id, item);
    }
    return map;
  };
  const originalNodes = byId(original);
  const firstNodes = byId(first);
  const secondNodes = byId(second);
  const nodeIds = [];
  const seenNodes = new Set();
  for (const id of [...originalNodes.keys(), ...firstNodes.keys(), ...secondNodes.keys()]) {
    if (seenNodes.has(id)) continue;
    seenNodes.add(id);
    nodeIds.push(id);
  }
  // A node filter narrows the comparison to what a caller asked about; ids the
  // samples do not carry at all never match, so they cannot widen the bound.
  const selected =
    Array.isArray(options.nodes) && options.nodes.length > 0
      ? nodeIds.filter((id) => options.nodes.includes(id))
      : nodeIds;

  for (const id of selected.slice(0, options.max_nodes)) {
    const base = nodeChannels(originalNodes.get(id));
    const left = nodeChannels(firstNodes.get(id));
    const right = nodeChannels(secondNodes.get(id));
    const fields = [];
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

  const slotsById = (sample) => {
    const map = new Map();
    for (const item of sample?.slots ?? []) {
      const id = typeof item?.id === "string" ? item.id : null;
      if (id !== null) map.set(id, item);
    }
    return map;
  };
  const originalSlots = slotsById(original);
  const firstSlots = slotsById(first);
  const secondSlots = slotsById(second);
  const slotIds = [];
  const seenSlots = new Set();
  for (const id of [...originalSlots.keys(), ...firstSlots.keys(), ...secondSlots.keys()]) {
    if (seenSlots.has(id)) continue;
    seenSlots.add(id);
    slotIds.push(id);
  }

  for (const id of slotIds.slice(0, options.max_slots)) {
    const base = slotChannels(originalSlots.get(id));
    const left = slotChannels(firstSlots.get(id));
    const right = slotChannels(secondSlots.get(id));
    const fields = [];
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
 * Every time entry keeps the normalized time the sampler actually used, so a
 * looping clip reports the pose behind the requested and echoed `times_s`, and
 * each entry is bounded on its own. `difference_count` totals the fields where
 * the proposals disagree, so a caller sees how far apart they are without
 * reading every entry, and an all-zero result says they sample the same pose.
 *
 * @param {Array<{time_s: number}&object>} original Samples of the original document, one per time.
 * @param {Array<{time_s: number}&object>} first Samples of the first proposal, in the same time order.
 * @param {Array<{time_s: number}&object>} second Samples of the second proposal, in the same time order.
 * @param {{requested?: number[]} & Partial<typeof VARIANT_LIMITS>} [limits] Requested times and bound overrides.
 * @returns {{times: Array<{time_s: number, difference_count: number, truncated: boolean, nodes: object[], slots: object[]}>, difference_count: number, truncated: boolean}}
 *   One bounded comparison per sample time and the totals.
 */
export function compareVariantSamples(original, first, second, limits = {}) {
  const options = { ...VARIANT_LIMITS, ...limits };
  const requested = options.requested ?? [];
  const times = [];
  let differenceCount = 0;
  let truncated = false;
  const count = Math.min(original.length, first.length, second.length, options.max_times);
  if (original.length > count) truncated = true;
  for (let index = 0; index < count; index += 1) {
    const compared = compareSample(original[index], first[index], second[index], options);
    if (compared.truncated) truncated = true;
    differenceCount += compared.difference_count;
    times.push({
      time_s: typeof original[index]?.time_s === "number" ? original[index].time_s : (requested[index] ?? null),
      difference_count: compared.difference_count,
      truncated: compared.truncated,
      nodes: compared.nodes,
      slots: compared.slots,
    });
  }
  return { times, difference_count: differenceCount, truncated };
}
