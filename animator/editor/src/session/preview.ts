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

  /** Visit one pair; `path` is the JSON Pointer of the value being compared. */
  function visit(
    beforeValue: unknown,
    afterValue: unknown,
    path: string,
    depth: number,
  ): void {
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
});

export type CompareLimits = {
  max_node_ids: number;
  max_clips: number;
  max_clip_nodes: number;
};

export type CompareClip = {
  clip: string;
  first_time_s: number | null;
  last_time_s: number | null;
  change_count: number;
  node_ids: string[];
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
    };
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
      node_ids: summary.nodes,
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

type ParsedEnvelope = { ok?: unknown; revision?: unknown; document?: unknown; error?: unknown };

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
    return {
      ok: true,
      revision,
      next_revision: nextRevision,
      preview: true,
      change_count: diff.change_count,
      truncated: diff.truncated,
      changes: diff.changes,
    };
  } finally {
    shadow.free();
  }
}
