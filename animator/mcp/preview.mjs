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

  /** Visit one pair; `path` is the JSON Pointer of the value being compared. */
  function visit(beforeValue, afterValue, path, depth) {
    visited += 1;
    if (visited > options.max_nodes) {
      truncated = true;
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
      // A bound, not a difference: the subtree is left unexamined and the
      // answer says so instead of pretending the value is unchanged.
      truncated = true;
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
});

/** Decode one JSON Pointer segment (RFC 6901). */
function pointerValue(segment) {
  return segment.replace(/~1/g, "/").replace(/~0/g, "~");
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
    const summary = { clip, first: null, last: null, count: 0, nodes: [], nodeSeen: new Set() };
    clips.set(clip, summary);
    return summary;
  };

  for (const change of diff.changes) {
    const segments = change.path.split("/").slice(1).map(pointerValue);
    if (segments[0] === "skeleton" && segments[1] === "nodes" && segments[2]) addNode(segments[2]);
    if (segments[0] === "poses" && segments[2] === "nodes" && segments[3]) addNode(segments[3]);
    if (segments[0] !== "clips" || !segments[1]) continue;
    const summary = clipAt(segments[1]);
    if (summary === null) continue;
    summary.count += 1;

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
      node_ids: summary.nodes,
    })),
    truncated,
  };
}
