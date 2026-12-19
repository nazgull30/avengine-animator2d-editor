//! Bounded clip-note reads and authorized-layer edit scope for the MCP surface.
//!
//! Two additive behaviours live here, both composed above the document owner in
//! `server.mjs` so they work identically for the standalone store and the
//! loopback bridge:
//!
//! - `animator_inspect { mode: "clip_notes" }` returns one bounded page of the
//!   `document.clip_notes` list that belongs to one clip. The page is limited
//!   by an explicit count and by a serialized-byte budget, and continues from
//!   an opaque cursor that names the last returned note index and the revision
//!   it was read at. Reading never mutates the store.
//! - `animator_apply` with the typed `apply_proposed_edits` command is
//!   authorized against the animation layer's source clip: the scope clip is
//!   resolved from the editor selection in bridge mode, or from
//!   `AVENGINE_ANIMATOR_MCP_SCOPE_CLIP` in standalone mode. The caller's own
//!   arguments never authorize themselves, and a refusal happens before the
//!   command reaches the store, so a rejected call changes neither document,
//!   revision nor history.
//!
//! Scope rules, all checked before any mutation:
//!
//! - every proposed edit and every selection must name the scope clip;
//! - when the scope clip carries a mask, every named node must be admitted by
//!   it (`mask.nodes.includes(node) !== mask.invert`), matching the runtime
//!   sampler and the editor mixer's clip-mask semantics;
//! - an `apply_proposed_edits` command may not share a batch with any other
//!   command, because the provenance of one authorization cannot cover a
//!   second, independently addressed write;
//! - a missing, stale or unresolvable scope refuses the edit instead of
//!   widening it.
//!
//! Deliberate limit without strict mode, mirrored in `README.md`: only the
//! typed selected-edit command is scope-checked. Direct commands such as
//! `set_keyframe`, `replace_document` and the mesh weight family still rely on
//! the store's revision, validation and authoring locks, and the mixer's own
//! layer weights are editor-local state that this module never reads.
//!
//! Strict scoped editing, enabled by the host with
//! `AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1`, closes that limit: every document
//! or project write that cannot be proven to address the authorized clip and
//! mask is refused before the store is touched. Only the typed selected edit is
//! let through, plus reads and the first document load into an empty store. A
//! replacement, a direct command, a mixed batch, undo, redo, a checkpoint
//! restore, or a caller that moves the editor selection itself is refused.

/** Environment variable naming the standalone scope clip. */
export const SCOPE_CLIP_ENV = "AVENGINE_ANIMATOR_MCP_SCOPE_CLIP";

/** Environment variable that makes every MCP write scope-checked. */
export const SCOPED_EDITING_ENV = "AVENGINE_ANIMATOR_MCP_SCOPED_EDITING";

/**
 * Tools that never change the document or the project and stay available under
 * strict scoped editing. Everything else is refused unless it is the typed
 * selected edit.
 */
const READ_ONLY_TOOLS = new Set([
  "animator_inspect",
  "animator_select",
  "animator_sample",
  "animator_analyze",
  "animator_export",
  "animator_native_preview",
  "animator_storyboard",
  "animator_compare",
]);

/**
 * Read the host's explicit strict-scoped-editing opt-in.
 *
 * Any value other than `1` or `true` keeps the previous behaviour, so an
 * unset, empty or misspelled variable never widens an authorization.
 *
 * @param {Record<string, string|undefined>} [env] Process environment.
 * @returns {boolean} True when every write must stay inside the layer scope.
 */
export function scopedEditingFromEnv(env = {}) {
  const raw = env?.[SCOPED_EDITING_ENV];
  if (typeof raw !== "string") return false;
  const value = raw.trim().toLowerCase();
  return value === "1" || value === "true";
}

/** Inspect mode that returns one bounded page of clip notes. */
export const INSPECT_NOTES_MODE = "clip_notes";

/** Command type whose edits are authorized by the layer scope. */
export const SCOPED_COMMAND_TYPE = "apply_proposed_edits";

/** Default and maximum number of notes in one page. */
export const DEFAULT_NOTE_LIMIT = 32;
export const MAX_NOTE_LIMIT = 256;

/**
 * Upper bound on one note page, in serialized note bytes.
 *
 * One note may be up to the schema's 2000 text bytes, so a full `limit` can
 * still exceed this budget; the page is narrowed instead of truncated
 * mid-note. A single note larger than the budget is returned alone.
 */
export const MAX_NOTE_PAGE_BYTES = 64 * 1024;

const NOTE_CURSOR_VERSION = 1;
const MAX_ID_LEN = 128;
/** Mirrors `ID_PATTERN` in `targets.mjs` and the schema id grammar. */
const ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;

/** Refusal raised before any document is handed to the store. */
export class ScopeError extends Error {
  /**
   * @param {string} code Stable machine-readable refusal code.
   * @param {string} message Human-readable explanation.
   * @param {Record<string, unknown>} [details] Optional addressing detail.
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ScopeError";
    this.code = code;
    this.details = details;
  }
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isId(value) {
  return typeof value === "string" && value.length <= MAX_ID_LEN && ID_PATTERN.test(value);
}

function requireId(value, path) {
  if (!isId(value)) {
    throw new ScopeError("invalid_id", `${path} is not a valid animator id`, { path });
  }
  return value;
}

function requireInteger(value, path, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ScopeError(
      "invalid_argument",
      `${path} must be an integer in ${min}..=${max}`,
      { path },
    );
  }
  return value;
}

function entriesOf(document, field) {
  const list = document[field];
  return Array.isArray(list) ? list.filter(isPlainObject) : [];
}

/**
 * Read the host-configured standalone scope clip.
 *
 * Standalone stdio has no editor selection and no mixer state, so the host
 * launcher names the authorized layer's source clip once at startup. An empty
 * or missing value means no scope, which refuses scoped edits.
 *
 * @param {Record<string, string|undefined>} [env] Process environment.
 * @returns {string|null} Authorized clip id, or `null` when unset.
 */
export function scopeClipFromEnv(env = {}) {
  const raw = env?.[SCOPE_CLIP_ENV];
  if (typeof raw !== "string" || raw.length === 0) return null;
  return isId(raw) ? raw : null;
}

/**
 * Resolve the authorization scope of one clip in a document.
 *
 * The scope is the clip plus the mask the clip itself carries, which is what
 * the mixer samples. A clip that the document no longer holds is stale: the
 * edit is refused instead of being re-authorized against a different layer.
 *
 * @param {object} document Snapshot document.
 * @param {string} clipId Clip id the caller was authorized for.
 * @returns {{clip: string, mask: string|null}} Resolved scope.
 */
export function resolveClipScope(document, clipId) {
  const clip = entriesOf(document, "clips").find((entry) => entry.id === clipId);
  if (clip === undefined) {
    throw new ScopeError(
      "stale_scope",
      `authorized clip "${clipId}" is not in the current document`,
      { clip: clipId },
    );
  }
  const mask = clip.mask ?? null;
  if (mask !== null && !isId(mask)) {
    throw new ScopeError("stale_scope", `clip "${clipId}" has an invalid mask reference`, {
      clip: clipId,
      mask,
    });
  }
  if (mask !== null) {
    const masks = Array.isArray(document.masks) ? document.masks.filter(isPlainObject) : [];
    if (!masks.some((entry) => entry.id === mask)) {
      throw new ScopeError(
        "stale_scope",
        `clip "${clipId}" names mask "${mask}", which the document does not hold`,
        { clip: clipId, mask },
      );
    }
  }
  return { clip: clipId, mask };
}

/** True when the scope mask admits `node`, matching `maskAllowsNode`. */
function maskAdmits(document, maskId, node) {
  const masks = Array.isArray(document.masks) ? document.masks.filter(isPlainObject) : [];
  const mask = masks.find((entry) => entry.id === maskId);
  if (mask === undefined) return false;
  const nodes = Array.isArray(mask.nodes) ? mask.nodes : [];
  return (nodes.includes(node) === true) !== (mask.invert === true);
}

function requireFieldId(record, field, path) {
  if (!isPlainObject(record)) {
    throw new ScopeError("invalid_argument", `${path} must be an object`, { path });
  }
  return requireId(record[field], `${path}.${field}`);
}

/**
 * Byte-deterministic note page cursor.
 *
 * The token names the last returned note index and the clip and revision it
 * belonged to, so a caller cannot splice a page from another clip and a changed
 * store is reported instead of silently skipping or repeating notes.
 */
function encodeNoteCursor(clip, index, revision) {
  const payload = [
    NOTE_CURSOR_VERSION,
    Number.isSafeInteger(revision) ? revision : null,
    clip,
    index,
  ];
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeNoteCursor(value, clip, revision) {
  if (typeof value !== "string" || value.length === 0 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new ScopeError("invalid_cursor", "cursor is not a clip-note cursor", {
      path: "cursor",
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw new ScopeError("invalid_cursor", "cursor is not a clip-note cursor", {
      path: "cursor",
    });
  }
  const valid =
    Array.isArray(parsed) &&
    parsed.length === 4 &&
    parsed[0] === NOTE_CURSOR_VERSION &&
    (parsed[1] === null || Number.isSafeInteger(parsed[1])) &&
    isId(parsed[2]) &&
    Number.isSafeInteger(parsed[3]) &&
    parsed[3] >= 0;
  if (!valid) {
    throw new ScopeError("invalid_cursor", "cursor is not a clip-note cursor", {
      path: "cursor",
    });
  }
  if (parsed[2] !== clip) {
    throw new ScopeError(
      "invalid_cursor",
      `cursor belongs to clip "${parsed[2]}", not "${clip}"`,
      { path: "cursor", expected: clip, actual: parsed[2] },
    );
  }
  if (parsed[1] !== null && Number.isSafeInteger(revision) && parsed[1] !== revision) {
    throw new ScopeError(
      "stale_cursor",
      `cursor was read at revision ${parsed[1]}, not ${revision}`,
      { path: "cursor", expected: revision, actual: parsed[1] },
    );
  }
  return parsed[3];
}

/**
 * One bounded page of the notes that belong to `clip`.
 *
 * @param {object} document Snapshot document.
 * @param {{clip: string, cursor?: string|null, limit?: number, revision?: number|null}} request
 *   Page request; `clip` is required and the cursor is the previous reply's.
 * @returns {{total: number, returned: number, truncated: boolean, next_cursor: string|null, notes: object[]}}
 */
export function clipNotesPage(document, request) {
  if (!isPlainObject(document)) {
    throw new ScopeError("invalid_document", "no document is loaded", {});
  }
  const clip = requireId(
    isPlainObject(request) ? request.clip : undefined,
    "clip",
  );
  if (!entriesOf(document, "clips").some((entry) => entry.id === clip)) {
    throw new ScopeError("unknown_clip", `no clip has id "${clip}"`, { clip });
  }
  const limit = requireInteger(
    request.limit === undefined ? DEFAULT_NOTE_LIMIT : request.limit,
    "limit",
    1,
    MAX_NOTE_LIMIT,
  );
  const revision = Number.isSafeInteger(request.revision) ? request.revision : null;
  const notes = Array.isArray(document.clip_notes)
    ? document.clip_notes.filter((entry) => isPlainObject(entry) && entry.clip === clip)
    : [];
  // A cursor names the last returned note's position in the clip's own filtered
  // list, so pages continue by identity rather than by a shifting offset.
  let start = 0;
  if (request.cursor !== undefined && request.cursor !== null) {
    start = decodeNoteCursor(request.cursor, clip, revision) + 1;
    if (start > notes.length) {
      throw new ScopeError(
        "stale_cursor",
        "cursor is beyond the notes this clip now holds; restart the traversal",
        { path: "cursor" },
      );
    }
  }
  const page = [];
  let pageBytes = 0;
  for (let index = start; index < notes.length; index += 1) {
    if (page.length >= limit) break;
    const note = notes[index];
    const entry = { index, time_s: note.time_s, text: note.text };
    const size = Buffer.byteLength(JSON.stringify(entry), "utf8") + (page.length === 0 ? 0 : 1);
    if (page.length > 0 && pageBytes + size > MAX_NOTE_PAGE_BYTES) break;
    page.push(entry);
    pageBytes += size;
  }
  const truncated = start + page.length < notes.length;
  return {
    total: notes.length,
    returned: page.length,
    truncated,
    next_cursor: truncated ? encodeNoteCursor(clip, page[page.length - 1].index, revision) : null,
    notes: page,
  };
}

/** Inspect mode that returns one bounded page of one clip's transform keys. */
export const INSPECT_KEYS_MODE = "clip_keys";

/** Default and maximum number of transform keys in one page. */
export const DEFAULT_KEY_LIMIT = 32;
export const MAX_KEY_LIMIT = 128;

/**
 * Upper bound on one key page, in serialized key bytes.
 *
 * One page holds at most `MAX_KEY_LIMIT` keys, so a full page stays far below
 * the document-sized snapshot an unfiltered read would cost. A single key that
 * exceeds this budget is still returned alone instead of being split.
 */
export const MAX_KEY_PAGE_BYTES = 16 * 1024;

/** Transform channels in the fixed order a key page enumerates. */
export const KEY_CHANNELS = Object.freeze(["translation", "rotation", "scale", "shear"]);

/** Analyze mode that returns one bounded page of motion findings. */
export const ANALYZE_ISSUES_MODE = "issues";

/** Default and maximum number of findings in one issues page. */
export const DEFAULT_ISSUES_LIMIT = 16;
export const MAX_ISSUES_LIMIT = 64;

/**
 * Every threshold member a pose diagnostics request accepts.
 *
 * All five members carry a runtime default, so a pose run always measures
 * every configured check; the coverage report states which limits the caller
 * supplied explicitly and which were left to the runtime default.
 */
export const POSE_THRESHOLD_FIELDS = Object.freeze([
  "max_gap_units",
  "max_detachment_growth_units",
  "min_overlap_area_units2",
  "max_stretch_ratio",
  "max_weight_gradient",
]);

/** Unit each pose finding kind is measured in. */
const POSE_FINDING_UNITS = Object.freeze({
  gap: "rig_units",
  detached_part: "rig_units",
  clipping: "rig_units2",
  inverted_triangle: "rig_units2",
  unstable_weights: "fraction",
});

/**
 * Every opt-in threshold member a motion diagnostics request accepts.
 *
 * The runtime only raises a finding for a limit the caller supplied, so the
 * absent members are what makes a zero issue count ambiguous. The issues page
 * reports both sets instead of presenting an empty list as a clean verdict.
 */
export const MOTION_THRESHOLD_FIELDS = Object.freeze([
  "joint_break_units",
  "loop_gap_units",
  "loop_velocity_units_per_s",
  "speed_units_per_s",
  "rotation_rad_per_s",
  "jerk_units_per_s3",
  "ground_y_units",
  "ground_nodes",
]);

/** Unit each runtime finding kind is measured in. */
const ISSUE_UNITS = Object.freeze({
  foot_slide: "rig_units",
  joint_break: "rig_units",
  segment_stretch: "fraction",
  loop_gap: "rig_units",
  loop_velocity: "rig_units_per_s",
  speed_spike: "rig_units_per_s",
  rotation_spike: "rad_per_s",
  ground_penetration: "rig_units",
  jerk_spike: "rig_units_per_s3",
});

/**
 * Summary metrics a correction delta compares before and after.
 *
 * Every row names an existing `animator_analyze` summary value and reports it
 * verbatim; a delta is the plain arithmetic difference. No field combines two
 * measurements into a new score, and a row without both sides stays marked
 * unavailable instead of being filled with a zero.
 *
 * @type {ReadonlyArray<{detail: string, unit: string, read: (summary: object) => number|null}>}
 */
export const MOTION_DELTA_METRICS = Object.freeze([
  {
    detail: "summary.velocity_peak.units_per_s",
    unit: "rig_units_per_s",
    read: (summary) => numberAt(summary, ["velocity_peak", "units_per_s"]),
  },
  {
    detail: "summary.acceleration_peak.units_per_s2",
    unit: "rig_units_per_s2",
    read: (summary) => numberAt(summary, ["acceleration_peak", "units_per_s2"]),
  },
  {
    detail: "summary.jerk_peak.units_per_s3",
    unit: "rig_units_per_s3",
    read: (summary) => numberAt(summary, ["jerk_peak", "units_per_s3"]),
  },
  {
    detail: "summary.path_turn_peak.max_turn_rad",
    unit: "rad",
    read: (summary) => numberAt(summary, ["path_turn_peak", "max_turn_rad"]),
  },
  {
    detail: "summary.max_loop_gap.world_translation_units",
    unit: "rig_units",
    read: (summary) => numberAt(summary, ["max_loop_gap", "world_translation_units"]),
  },
  {
    detail: "summary.max_contact_slide.max_slide_units",
    unit: "rig_units",
    read: (summary) => numberAt(summary, ["max_contact_slide", "max_slide_units"]),
  },
  {
    detail: "summary.max_joint_deviation.max_deviation_rad",
    unit: "rad",
    read: (summary) => numberAt(summary, ["max_joint_deviation", "max_deviation_rad"]),
  },
  {
    detail: "summary.issue_count",
    unit: "count",
    read: (summary) => numberAt(summary, ["issue_count"]),
  },
  {
    detail: "summary.issue_error_count",
    unit: "count",
    read: (summary) => numberAt(summary, ["issue_error_count"]),
  },
  {
    detail: "summary.issue_warning_count",
    unit: "count",
    read: (summary) => numberAt(summary, ["issue_warning_count"]),
  },
]);

/**
 * Command types that rewrite one clip's sampled motion.
 *
 * A batch may nest `batch` entries, so the scan below recurses. Only commands
 * that name a clip take part: a whole-document replacement is not a motion
 * correction and gets no diagnostics delta.
 */
export const CORRECTION_COMMAND_TYPES = Object.freeze([
  "filter_clip_motion",
  "simplify_clip_motion",
  "repair_clip_loop_seam",
  "correct_contact_drift",
  "bake_procedural_motion",
  "bake_motion_variant",
]);

/** Read one finite number at a nested summary path, or `null`. */
function numberAt(value, path) {
  let cursor = value;
  for (const key of path) {
    if (!isPlainObject(cursor)) return null;
    cursor = cursor[key];
  }
  return typeof cursor === "number" && Number.isFinite(cursor) ? cursor : null;
}


const KEY_CURSOR_VERSION = 1;

/**
 * Byte-deterministic clip-key page cursor.
 *
 * Like the note cursor it names the clip, the revision the page came from and
 * the position of the last returned key in the clip's own key order, so a
 * caller cannot splice a page from another clip and a changed store is
 * reported as `stale_cursor` instead of silently skipping or repeating keys.
 */
function encodeKeyCursor(clip, index, revision) {
  const payload = [
    KEY_CURSOR_VERSION,
    Number.isSafeInteger(revision) ? revision : null,
    clip,
    index,
  ];
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeKeyCursor(value, clip, revision) {
  if (typeof value !== "string" || value.length === 0 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new ScopeError("invalid_cursor", "cursor is not a clip-key cursor", {
      path: "cursor",
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw new ScopeError("invalid_cursor", "cursor is not a clip-key cursor", {
      path: "cursor",
    });
  }
  const valid =
    Array.isArray(parsed) &&
    parsed.length === 4 &&
    parsed[0] === KEY_CURSOR_VERSION &&
    (parsed[1] === null || Number.isSafeInteger(parsed[1])) &&
    isId(parsed[2]) &&
    Number.isSafeInteger(parsed[3]) &&
    parsed[3] >= 0;
  if (!valid) {
    throw new ScopeError("invalid_cursor", "cursor is not a clip-key cursor", {
      path: "cursor",
    });
  }
  if (parsed[2] !== clip) {
    throw new ScopeError(
      "invalid_cursor",
      `cursor belongs to clip "${parsed[2]}", not "${clip}"`,
      { path: "cursor", expected: clip, actual: parsed[2] },
    );
  }
  if (parsed[1] !== null && Number.isSafeInteger(revision) && parsed[1] !== revision) {
    throw new ScopeError(
      "stale_cursor",
      `cursor was read at revision ${parsed[1]}, not ${revision}`,
      { path: "cursor", expected: revision, actual: parsed[1] },
    );
  }
  return parsed[3];
}

/**
 * The authoring locks that cover one clip's transform keys.
 *
 * Bone, track, key and time-range locks stay independent in the schema, so one
 * reader answers them together: a locked bone protects every key of its node,
 * a track lock one clip/node pair, a key lock one exact address and a time
 * range every key inside it. The page reports the combined verdict so a caller
 * knows which listed keys an edit cannot move.
 */
function keyLocks(document, clip) {
  const bones = new Set(
    (Array.isArray(document.locked_bones) ? document.locked_bones : []).filter(
      (entry) => typeof entry === "string",
    ),
  );
  const tracks = new Set();
  for (const entry of entriesOf(document, "locked_tracks")) {
    if (entry.clip === clip && typeof entry.node === "string") tracks.add(entry.node);
  }
  const keys = new Set();
  for (const entry of entriesOf(document, "locked_keys")) {
    if (entry.clip !== clip) continue;
    keys.add(`${entry.node}|${entry.channel}|${entry.time_s}`);
  }
  const ranges = entriesOf(document, "locked_time_ranges")
    .filter(
      (entry) =>
        entry.clip === clip && Number.isFinite(entry.start_s) && Number.isFinite(entry.end_s),
    )
    .map((entry) => [entry.start_s, entry.end_s]);
  const coversTrack = (node) => bones.has(node) || tracks.has(node);
  return {
    coversTrack,
    locked(node, channel, time) {
      if (coversTrack(node)) return true;
      if (keys.has(`${node}|${channel}|${time}`)) return true;
      return ranges.some(([start, end]) => time >= start && time <= end);
    },
  };
}

/**
 * One bounded page of one clip's transform keys.
 *
 * The page replaces the document-sized snapshot read for the common question
 * "what keys does this clip hold". Keys are enumerated in a fixed order — track
 * order, then `translation`, `rotation`, `scale` and `shear`, then the stored
 * time order — so a cursor addresses the same key across calls, and each entry
 * carries the node, channel and exact time that address it, the authored value
 * and interpolation, and whether an authoring lock covers it.
 *
 * @param {object} document Snapshot document.
 * @param {{clip: string, node?: string|null, channels?: string[]|null, cursor?: string|null, limit?: number, revision?: number|null}} request
 *   Page request; `clip` is required and the cursor is the previous reply's.
 * @returns {{duration_s: number, total: number, returned: number, truncated: boolean, next_cursor: string|null, channels: object[], keys: object[]}}
 *   The bounded page plus per-channel key ranges.
 */
export function clipKeyPage(document, request) {
  if (!isPlainObject(document)) {
    throw new ScopeError("invalid_document", "no document is loaded", {});
  }
  const clip = requireId(isPlainObject(request) ? request.clip : undefined, "clip");
  const clipEntry = entriesOf(document, "clips").find((entry) => entry.id === clip);
  if (clipEntry === undefined) {
    throw new ScopeError("unknown_clip", `no clip has id "${clip}"`, { clip });
  }
  const node =
    request.node === undefined || request.node === null ? null : requireId(request.node, "node");
  if (node !== null) {
    const known = entriesOf(document.skeleton, "nodes").some((entry) => entry.id === node);
    if (!known) throw new ScopeError("unknown_node", `no node has id "${node}"`, { node });
  }
  const listed = Array.isArray(request.channels) ? request.channels : null;
  if (request.channels !== undefined && request.channels !== null && listed === null) {
    throw new ScopeError("invalid_argument", "channels must be an array of transform channels", {
      path: "channels",
    });
  }
  for (const channel of listed ?? []) {
    if (!KEY_CHANNELS.includes(channel)) {
      throw new ScopeError(
        "invalid_argument",
        `channels must name at least one of ${KEY_CHANNELS.join(", ")}`,
        { path: "channels" },
      );
    }
  }
  const channels = listed === null ? [...KEY_CHANNELS] : KEY_CHANNELS.filter((c) => listed.includes(c));
  if (channels.length === 0) {
    throw new ScopeError(
      "invalid_argument",
      `channels must name at least one of ${KEY_CHANNELS.join(", ")}`,
      { path: "channels" },
    );
  }
  const limit = requireInteger(
    request.limit === undefined ? DEFAULT_KEY_LIMIT : request.limit,
    "limit",
    1,
    MAX_KEY_LIMIT,
  );
  const revision = Number.isSafeInteger(request.revision) ? request.revision : null;
  const locks = keyLocks(document, clip);
  const wanted = new Set(channels);

  /** Walk the clip's keys in page order; `visit` returns true to stop. */
  const walk = (visit) => {
    let index = 0;
    for (const track of Array.isArray(clipEntry.transform_tracks)
      ? clipEntry.transform_tracks
      : []) {
      if (!isPlainObject(track) || typeof track.node !== "string") continue;
      if (node !== null && track.node !== node) continue;
      for (const channel of KEY_CHANNELS) {
        if (!wanted.has(channel)) continue;
        const keys = track[channel];
        if (!Array.isArray(keys)) continue;
        for (const key of keys) {
          if (!isPlainObject(key) || !Number.isFinite(key.time_s)) continue;
          if (visit({ node: track.node, channel, key, index }) === true) return;
          index += 1;
        }
      }
    }
  };

  const ranges = new Map();
  let total = 0;
  walk(({ node: trackNode, channel, key }) => {
    total += 1;
    const range = ranges.get(channel) ?? { count: 0, first: null, last: null, locked: 0 };
    range.count += 1;
    if (range.first === null || key.time_s < range.first) range.first = key.time_s;
    if (range.last === null || key.time_s > range.last) range.last = key.time_s;
    if (locks.locked(trackNode, channel, key.time_s)) range.locked += 1;
    ranges.set(channel, range);
  });

  let start = 0;
  if (request.cursor !== undefined && request.cursor !== null) {
    start = decodeKeyCursor(request.cursor, clip, revision) + 1;
    if (start > total) {
      throw new ScopeError(
        "stale_cursor",
        "cursor is beyond the keys this clip now holds; restart the traversal",
        { path: "cursor" },
      );
    }
  }

  const page = [];
  let pageBytes = 0;
  walk(({ node: trackNode, channel, key, index }) => {
    if (index < start) return false;
    if (page.length >= limit) return true;
    const entry = {
      index,
      node: trackNode,
      channel,
      time_s: key.time_s,
      value: key.value,
      interpolation: key.interpolation ?? null,
      locked: locks.locked(trackNode, channel, key.time_s),
    };
    const size = Buffer.byteLength(JSON.stringify(entry), "utf8") + (page.length === 0 ? 0 : 1);
    if (page.length > 0 && pageBytes + size > MAX_KEY_PAGE_BYTES) return true;
    page.push(entry);
    pageBytes += size;
    return false;
  });

  const truncated = start + page.length < total;
  return {
    duration_s: Number.isFinite(clipEntry.duration_s) ? clipEntry.duration_s : 0,
    total,
    returned: page.length,
    truncated,
    next_cursor: truncated ? encodeKeyCursor(clip, page[page.length - 1].index, revision) : null,
    channels: channels.map((channel) => {
      const range = ranges.get(channel);
      return {
        channel,
        key_count: range === undefined ? 0 : range.count,
        first_time_s: range === undefined ? null : range.first,
        last_time_s: range === undefined ? null : range.last,
        locked_key_count: range === undefined ? 0 : range.locked,
      };
    }),
    keys: page,
  };
}

/** The threshold members a request actually supplied, in registry order. */
function providedThresholds(request) {
  const thresholds = isPlainObject(request) ? request.thresholds : null;
  if (!isPlainObject(thresholds)) return [];
  return MOTION_THRESHOLD_FIELDS.filter((name) => {
    const value = thresholds[name];
    if (value === undefined || value === null) return false;
    return !Array.isArray(value) || value.length > 0;
  });
}

/**
 * One bounded page of the motion findings an existing full report holds.
 *
 * The runtime sorts findings once in a fixed kind, time and node order and caps
 * the list at 64; this page takes a prefix of that order and never re-ranks it,
 * so a `detail` reference names the same finding in every page size. A request
 * without thresholds is reported as unavailable instead of as a clean zero,
 * because the runtime raises no finding for a limit the caller never set.
 *
 * @param {object} report A `MotionDiagnosticsReport` from `animator_analyze`.
 * @param {{limit?: number, thresholds?: object}} [request] Page request.
 * @returns {object} Threshold coverage, finding counts and the bounded page.
 */
export function motionIssuePage(report, request = {}) {
  if (!isPlainObject(report)) {
    throw new ScopeError("invalid_document", "no diagnostics report is available", {});
  }
  const limit = requireInteger(
    request.limit === undefined ? DEFAULT_ISSUES_LIMIT : request.limit,
    "limit",
    1,
    MAX_ISSUES_LIMIT,
  );
  const all = Array.isArray(report.issues) ? report.issues.filter(isPlainObject) : [];
  const provided = providedThresholds(request);
  const missing = MOTION_THRESHOLD_FIELDS.filter((name) => !provided.includes(name));
  const errorCount = all.filter((issue) => issue.severity === "error").length;
  const page = all.slice(0, limit).map((issue, index) => {
    const kind = typeof issue.kind === "string" ? issue.kind : "unknown";
    return {
      detail: `report.issues[${index}]`,
      kind,
      severity: issue.severity,
      node: issue.node,
      time_s: issue.time_s,
      value: issue.value,
      threshold: issue.threshold,
      unit: ISSUE_UNITS[kind] ?? "unknown",
    };
  });
  const truncated = page.length < all.length || report.truncated === true;
  return {
    thresholds: { provided, missing },
    issue_metrics: {
      available: provided.length > 0,
      reason:
        provided.length > 0
          ? null
          : "no thresholds were provided, so the runtime reports no findings",
    },
    issue_count: all.length,
    issue_error_count: errorCount,
    issue_warning_count: all.length - errorCount,
    issues_truncated: report.truncated === true,
    limit,
    returned: page.length,
    truncated,
    detail_base: "report.issues",
    issues: page,
  };
}

/**
 * One bounded page of the pose findings an existing full report holds.
 *
 * The runtime orders findings by time, kind and geometry and caps the list at
 * 64; this page takes a prefix of that order and never re-ranks it, so a
 * `detail` reference names the same finding in every page size. Each entry
 * keeps the stable `id`, the sample `time_s` and the slot, attachment and
 * vertex, island, edge or triangle indices an existing correction command
 * needs, so a reviewer can page the findings and repair one location without
 * re-deriving geometry.
 *
 * @param {object} report A `PoseDiagnosticReport` from `animator_analyze`.
 * @param {{limit?: number, thresholds?: object}} [request] Page request.
 * @returns {object} Threshold coverage, finding counts and the bounded page.
 */
export function poseFindingPage(report, request = {}) {
  if (!isPlainObject(report)) {
    throw new ScopeError("invalid_document", "no pose diagnostics report is available", {});
  }
  const limit = requireInteger(
    request.limit === undefined ? DEFAULT_ISSUES_LIMIT : request.limit,
    "limit",
    1,
    MAX_ISSUES_LIMIT,
  );
  const all = Array.isArray(report.findings) ? report.findings.filter(isPlainObject) : [];
  const supplied = isPlainObject(request.thresholds) ? request.thresholds : {};
  const provided = POSE_THRESHOLD_FIELDS.filter((name) => {
    const value = supplied[name];
    return value !== undefined && value !== null;
  });
  const missing = POSE_THRESHOLD_FIELDS.filter((name) => !provided.includes(name));
  const page = all.slice(0, limit).map((finding, index) => {
    const kind = typeof finding.kind === "string" ? finding.kind : "unknown";
    const entry = {
      detail: `report.findings[${index}]`,
      id: finding.id,
      kind,
      time_s: finding.time_s,
      unit: POSE_FINDING_UNITS[kind] ?? "unknown",
    };
    if (kind === "gap") {
      Object.assign(entry, {
        slot: finding.slot,
        attachment: finding.attachment,
        vertices: [finding.first_vertex, finding.second_vertex],
        rest_distance_units: finding.rest_distance_units,
        value: finding.posed_distance_units,
        threshold: finding.threshold_units,
      });
    } else if (kind === "detached_part") {
      Object.assign(entry, {
        slot: finding.slot,
        attachment: finding.attachment,
        islands: [finding.first_island, finding.second_island],
        rest_separation_units: finding.rest_separation_units,
        value: finding.posed_separation_units,
        threshold: finding.threshold_units,
      });
    } else if (kind === "clipping") {
      Object.assign(entry, {
        triangles: [finding.first, finding.second],
        region: finding.region,
        value: finding.overlap_area_units2,
        threshold: finding.threshold_units2,
      });
    } else if (kind === "inverted_triangle") {
      Object.assign(entry, {
        slot: finding.slot,
        attachment: finding.attachment,
        triangle: finding.triangle,
        rest_signed_area_units2: finding.rest_signed_area_units2,
        value: finding.signed_area_units2,
        threshold: null,
      });
    } else if (kind === "unstable_weights") {
      Object.assign(entry, {
        slot: finding.slot,
        attachment: finding.attachment,
        vertices: [finding.first_vertex, finding.second_vertex],
        weight_gradient: finding.weight_gradient,
        value: finding.stretch_ratio,
        threshold: finding.max_stretch_ratio,
      });
    }
    return entry;
  });
  const truncated = page.length < all.length || report.truncated === true;
  return {
    thresholds: { provided, missing },
    finding_metrics: { available: true, reason: null },
    finding_count: all.length,
    findings_truncated: report.truncated === true,
    healthy: report.healthy === true,
    limit,
    returned: page.length,
    truncated,
    detail_base: "report.findings",
    findings: page,
  };
}

/**
 * Clip-scoped motion corrections named by one `animator_apply` argument object.
 *
 * Nested `batch` entries are scanned as one batch and only the first mention of
 * a clip is kept, so a batch that filters and simplifies the same clip gets one
 * before/after comparison instead of one per command.
 *
 * @param {object} args An `animator_apply` argument object.
 * @returns {Array<{clip: string, skin: string|null}>} Correction targets.
 */
export function clipMotionCorrections(args) {
  const found = [];
  const seen = new Set();
  const visit = (command) => {
    if (!isPlainObject(command)) return;
    if (command.type === "batch") {
      for (const nested of Array.isArray(command.commands) ? command.commands : []) visit(nested);
      return;
    }
    if (!CORRECTION_COMMAND_TYPES.includes(command.type) || !isId(command.clip)) return;
    if (seen.has(command.clip)) return;
    seen.add(command.clip);
    found.push({ clip: command.clip, skin: isId(command.skin) ? command.skin : null });
  };
  if (isPlainObject(args)) {
    visit(args.command);
    for (const command of Array.isArray(args.commands) ? args.commands : []) visit(command);
  }
  return found;
}

/**
 * Compare two existing diagnostics summaries metric by metric.
 *
 * Each row keeps both measured values and their plain difference. When either
 * side is absent the row is marked unavailable with a reason; counting rows are
 * additionally marked unavailable without thresholds, because the runtime only
 * raises a finding for a configured limit.
 *
 * @param {object} before Summary before the correction.
 * @param {object} after Summary after the correction.
 * @param {{thresholdsProvided?: boolean}} [options] Comparison context.
 * @returns {object[]} One delta row per existing summary metric.
 */
export function motionDeltaMetrics(before, after, options = {}) {
  const thresholdsProvided = options.thresholdsProvided === true;
  return MOTION_DELTA_METRICS.map(({ detail, unit, read }) => {
    const beforeValue = isPlainObject(before) ? read(before) : null;
    const afterValue = isPlainObject(after) ? read(after) : null;
    const row = { detail, unit, before: beforeValue, after: afterValue, delta: null };
    if (beforeValue === null || afterValue === null) {
      row.available = false;
      row.reason = "the summary does not measure this metric for the request";
      return row;
    }
    row.delta = afterValue - beforeValue;
    if (!thresholdsProvided && detail.startsWith("summary.issue_")) {
      row.available = false;
      row.reason =
        "no thresholds were provided, so finding counts only reflect configured limits";
      return row;
    }
    row.available = true;
    return row;
  });
}


/** Largest number of accepted steps one bounded repair may commit. */
export const MAX_REPAIR_STEPS = 16;

/** Largest number of rejected steps one bounded repair may undo before stopping. */
export const MAX_REPAIR_REJECTIONS = 8;

/** Largest number of protected nodes one repair request may name. */
export const MAX_REPAIR_PROTECTED_NODES = 64;

/** Largest number of unresolved findings one repair reply lists. */
export const MAX_REPAIR_UNRESOLVED = 8;

/**
 * When a bounded repair puts a saved checkpoint back.
 *
 * `on_error` restores only when a step could not be applied or measured, so an
 * unexpected failure cannot leave a half-applied repair behind. `always` also
 * restores after a rejection stop, so nothing from an unsuccessful attempt
 * stays committed. `never` keeps whatever the repair committed.
 */
export const REPAIR_RESTORE_MODES = Object.freeze(["on_error", "always", "never"]);

/**
 * The measured report evidence one repair verdict is decided on.
 *
 * Only findings the caller's own exceptions did not accept are counted as
 * defects, so a declared stylization neither blocks nor rewards a step. Checks
 * that stopped being measured and a newly truncated finding list are evidence
 * loss, which a repair must not trade for a lower count.
 *
 * @param {object} report An `animator_analyze` report-mode report.
 * @returns {{errors: number, warnings: number, intentional: number, measured_checks: number, truncated: boolean}}
 *   The counts a verdict compares.
 */
export function repairReportMetrics(report) {
  const findings = Array.isArray(report?.findings) ? report.findings.filter(isPlainObject) : [];
  const accepted = (finding) => isPlainObject(finding.intentional);
  const count = (severity) =>
    findings.filter((finding) => finding.severity === severity && !accepted(finding)).length;
  const checks = Array.isArray(report?.checks) ? report.checks.filter(isPlainObject) : [];
  return {
    errors: count("error"),
    warnings: count("warning"),
    intentional: findings.filter(accepted).length,
    measured_checks: checks.filter((check) => check.availability?.state === "measured").length,
    truncated: report?.truncated === true || report?.source_truncated === true,
  };
}

/**
 * Decide one repair step from two existing report measurements.
 *
 * The rule is severity-ordered rather than a new composite score: unaccepted
 * errors decide first, unaccepted warnings only break an error tie, and losing
 * measured coverage or gaining a truncated finding list is always a regression
 * because it compares fewer measurements. An accepted exception keeps its
 * finding out of both counts, so intentional stylization can neither be
 * "fixed" for a reward nor blocked as a defect.
 *
 * @param {object} before Evidence before the step.
 * @param {object} after Evidence after the step.
 * @returns {{verdict: "improved"|"regressed"|"no_improvement", reason: string}}
 *   The verdict plus the measured sentence behind it.
 */
export function repairStepVerdict(before, after) {
  if (after.errors > before.errors) {
    return {
      verdict: "regressed",
      reason: `unaccepted error findings rose from ${before.errors} to ${after.errors}`,
    };
  }
  if (after.measured_checks < before.measured_checks) {
    return {
      verdict: "regressed",
      reason: `measured checks fell from ${before.measured_checks} to ${after.measured_checks}`
    };
  }
  if (after.truncated && !before.truncated) {
    return { verdict: "regressed", reason: "the finding list became truncated" };
  }
  if (after.errors < before.errors) {
    return {
      verdict: "improved",
      reason: `unaccepted error findings fell from ${before.errors} to ${after.errors}`,
    };
  }
  if (after.warnings > before.warnings) {
    return {
      verdict: "regressed",
      reason: `unaccepted warning findings rose from ${before.warnings} to ${after.warnings}`
    };
  }
  if (after.warnings < before.warnings) {
    return {
      verdict: "improved",
      reason: `unaccepted warning findings fell from ${before.warnings} to ${after.warnings}`
    };
  }
  return { verdict: "no_improvement", reason: "the step left every measured count unchanged" };
}

/**
 * One bounded list of the findings a repair did not resolve.
 *
 * Findings the caller's exceptions accepted are left out, and the list is a
 * prefix of the runtime's own order so a `detail` reference addresses the same
 * finding the report holds.
 *
 * @param {object} report An `animator_analyze` report-mode report.
 * @param {number} [limit] Largest number of findings to list.
 * @returns {{total: number, returned: number, truncated: boolean, issues: object[]}}
 *   The bounded unresolved list.
 */
export function repairUnresolvedIssues(report, limit = MAX_REPAIR_UNRESOLVED) {
  const findings = Array.isArray(report?.findings) ? report.findings.filter(isPlainObject) : [];
  const open = findings
    .map((finding, index) => ({ finding, index }))
    .filter((entry) => !isPlainObject(entry.finding.intentional));
  const page = open.slice(0, limit).map(({ finding, index }) => ({
    detail: `report.findings[${index}]`,
    check: finding.check ?? null,
    kind: finding.kind ?? null,
    severity: finding.severity ?? null,
    node: finding.node ?? null,
    time_s: finding.time_s ?? null,
    value: finding.value ?? null,
    threshold: finding.threshold ?? null,
    units: finding.units ?? null,
  }));
  return {
    total: open.length,
    returned: page.length,
    truncated: page.length < open.length,
    issues: page,
  };
}

/**
 * The authoring locks and protected nodes one clip correction would rewrite.
 *
 * A correction command re-authors whole tracks, and the corrected clip can move
 * every descendant of its animated nodes, so a bone lock or a caller-declared
 * read-only node cannot be proven untouched and blocks the whole step. A track,
 * key or time-range lock blocks when it covers the clip's own addresses; key and
 * range entries that cover no existing key are left out because they protect
 * nothing the correction would rewrite. Returning the reason list instead of the
 * first refusal lets a caller see every protected address at once.
 *
 * @param {object} document Snapshot document.
 * @param {string} clip Clip id the step targets.
 * @param {string[]} protectedNodes Nodes the caller declared read-only.
 * @returns {object[]} One entry per lock or protected node covering the clip.
 */
export function repairClipBlockers(document, clip, protectedNodes = []) {
  const entry = entriesOf(document, "clips").find((candidate) => candidate.id === clip);
  const tracks = Array.isArray(entry?.transform_tracks)
    ? entry.transform_tracks.filter(isPlainObject)
    : [];
  const trackNodes = new Set(tracks.map((track) => track.node).filter(isId));
  const skeletonNodes = new Set(
    entriesOf(document.skeleton ?? {}, "nodes")
      .map((node) => node.id)
      .filter(isId),
  );
  const addresses = new Set();
  for (const track of tracks) {
    for (const channel of ["translation", "rotation", "scale", "shear"]) {
      const keys = Array.isArray(track[channel]) ? track[channel] : [];
      for (const key of keys) {
        if (isPlainObject(key) && Number.isFinite(key.time_s)) {
          addresses.add(`${track.node}|${channel}|${key.time_s}`);
        }
      }
    }
  }
  const blockers = [];
  // A whole-clip re-author can move any node below an animated node, so every
  // locked bone stays a blocker without proving the corrected chain by hand.
  for (const node of (Array.isArray(document.locked_bones) ? document.locked_bones : []).filter(isId)) {
    blockers.push({ kind: "bone", node });
  }
  for (const lock of entriesOf(document, "locked_tracks")) {
    if (lock.clip === clip) blockers.push({ kind: "track", clip, node: lock.node });
  }
  for (const lock of entriesOf(document, "locked_keys")) {
    if (lock.clip === clip && addresses.has(`${lock.node}|${lock.channel}|${lock.time_s}`)) {
      blockers.push({
        kind: "key",
        clip,
        node: lock.node,
        channel: lock.channel,
        time_s: lock.time_s,
      });
    }
  }
  const times = [...addresses].map((address) =>
    Number(address.slice(address.lastIndexOf("|") + 1)),
  );
  for (const lock of entriesOf(document, "locked_time_ranges")) {
    if (lock.clip !== clip) continue;
    if (!Number.isFinite(lock.start_s) || !Number.isFinite(lock.end_s)) continue;
    if (times.some((time) => time >= lock.start_s && time <= lock.end_s)) {
      blockers.push({ kind: "time_range", clip, start_s: lock.start_s, end_s: lock.end_s });
    }
  }
  for (const node of protectedNodes) {
    if (skeletonNodes.has(node) || trackNodes.has(node)) {
      blockers.push({ kind: "protected_node", node });
    }
  }
  return blockers;
}

/** Assert that one selected-edit command stays inside the authorized layer. */
export function assertCommandInScope(command, scope, document) {
  if (!isPlainObject(command) || command.type !== SCOPED_COMMAND_TYPE) {
    throw new ScopeError(
      "invalid_argument",
      `only ${SCOPED_COMMAND_TYPE} commands are scope-authorized`,
      { path: "command.type" },
    );
  }
  const edits = command.edits;
  const selections = command.selections;
  if (!Array.isArray(edits) || !Array.isArray(selections)) {
    throw new ScopeError(
      "invalid_argument",
      "edits and selections must both be arrays",
      { path: "command" },
    );
  }
  const admit = (node, path) => {
    if (scope.mask === null) return;
    if (!maskAdmits(document, scope.mask, node)) {
      throw new ScopeError(
        "out_of_scope",
        `node "${node}" is outside the mask of the authorized layer clip "${scope.clip}"`,
        { path, clip: scope.clip, mask: scope.mask, node },
      );
    }
  };
  edits.forEach((edit, index) => {
    const path = `edits[${index}]`;
    const clip = requireFieldId(edit, "clip", path);
    if (clip !== scope.clip) {
      throw new ScopeError(
        "out_of_scope",
        `${path}.clip "${clip}" is not the authorized layer clip "${scope.clip}"`,
        { path: `${path}.clip`, expected: scope.clip, actual: clip },
      );
    }
    admit(requireFieldId(edit, "node", path), `${path}.node`);
  });
  selections.forEach((selection, index) => {
    const path = `selections[${index}]`;
    const clip = requireFieldId(selection, "clip", path);
    if (clip !== scope.clip) {
      throw new ScopeError(
        "out_of_scope",
        `${path}.clip "${clip}" is not the authorized layer clip "${scope.clip}"`,
        { path: `${path}.clip`, expected: scope.clip, actual: clip },
      );
    }
    admit(requireFieldId(selection, "node", path), `${path}.node`);
  });
  return scope;
}

/**
 * The scoped commands inside one `animator_apply` argument object.
 *
 * Returns `null` when the request contains no selected-edit command, so the
 * caller can forward it untouched.
 *
 * @param {unknown} args `animator_apply` arguments.
 * @returns {{command: object, path: string}[]|null}
 */
export function scopedCommandsOf(args) {
  if (!isPlainObject(args)) return null;
  const found = [];
  if (isPlainObject(args.command) && args.command.type === SCOPED_COMMAND_TYPE) {
    found.push({ command: args.command, path: "command" });
  }
  if (Array.isArray(args.commands)) {
    args.commands.forEach((command, index) => {
      if (isPlainObject(command) && command.type === SCOPED_COMMAND_TYPE) {
        found.push({ command, path: `commands[${index}]` });
      }
    });
  }
  return found.length === 0 ? null : found;
}

/**
 * Refuse a batch that mixes a selected edit with any other command.
 *
 * One authorization covers one layer's source clip; a second command in the
 * same atomic batch may address an unrelated target, so the batch is refused
 * before the store sees it.
 */
export function assertUnmixedBatch(args) {
  if (!isPlainObject(args)) return;
  if (isPlainObject(args.command) && Array.isArray(args.commands)) {
    throw new ScopeError(
      "invalid_argument",
      "command and commands are mutually exclusive",
      { path: "commands" },
    );
  }
  if (!Array.isArray(args.commands)) return;
  const scoped = args.commands.filter(
    (command) => isPlainObject(command) && command.type === SCOPED_COMMAND_TYPE,
  );
  if (scoped.length === 0) return;
  if (args.commands.length !== 1) {
    throw new ScopeError(
      "mixed_batch",
      `a ${SCOPED_COMMAND_TYPE} command may not share a batch with other commands`,
      { path: "commands" },
    );
  }
}

/**
 * Compose the note reader and the edit-scope gate above one document owner.
 *
 * @param {{call: Function, close?: Function}} owner Document owner.
 * @param {{env?: Record<string, string|undefined>}} [options]
 *   Environment; the authorized layer clip comes from `AVENGINE_ANIMATOR_MCP_SCOPE_CLIP`.
 * @returns {{call: (name: string, args: object) => Promise<object>, close?: Function}}
 */
export function composeScope(owner, { env = {} } = {}) {
  if (owner === null || typeof owner !== "object" || typeof owner.call !== "function") {
    throw new TypeError("composeScope(owner) requires an owner with { call }");
  }
  const inner = owner;
  const envClip = scopeClipFromEnv(env);
  const strict = scopedEditingFromEnv(env);

  function textResult(text, isError) {
    return { content: [{ type: "text", text }], isError: isError === true };
  }

  function succeed(body) {
    return textResult(JSON.stringify({ ok: true, ...body }), false);
  }

  function fail(body) {
    return textResult(JSON.stringify({ ok: false, ...body }), true);
  }

  function refusal(error, revision) {
    const body = isPlainObject(error) ? error : { message: String(error) };
    return fail({
      ...(Number.isSafeInteger(revision) ? { revision } : {}),
      error: { code: "scope_error", ...body },
    });
  }

  function failScope(error, revision) {
    const details = isPlainObject(error?.details) ? error.details : {};
    return refusal(
      {
        code: typeof error?.code === "string" ? error.code : "scope_error",
        message: error instanceof Error ? error.message : String(error),
        ...details,
      },
      revision,
    );
  }

  /** Why one `animator_apply` argument object cannot be proven in scope. */
  function strictApplyRefusal(args) {
    if (!isPlainObject(args)) {
      return new ScopeError("invalid_argument", "arguments must be an object", {});
    }
    const command = isPlainObject(args.command) ? args.command : null;
    const commands = Array.isArray(args.commands) ? args.commands : null;
    if (command !== null && commands !== null) {
      return new ScopeError(
        "invalid_argument",
        "command and commands are mutually exclusive",
        { tool: "animator_apply", path: "commands" },
      );
    }
    if (commands !== null) {
      if (commands.length !== 1) {
        return new ScopeError(
          "mixed_batch",
          `strict scoped editing accepts exactly one ${SCOPED_COMMAND_TYPE} command per batch`,
          { tool: "animator_apply", path: "commands", count: commands.length },
        );
      }
      const only = commands[0];
      if (!isPlainObject(only) || only.type !== SCOPED_COMMAND_TYPE) {
        return new ScopeError(
          "unscoped_write",
          `strict scoped editing only authorizes ${SCOPED_COMMAND_TYPE}; a direct command cannot be proven inside the layer scope`,
          { tool: "animator_apply", path: "commands[0].type" },
        );
      }
      return null;
    }
    if (command === null) {
      return new ScopeError(
        "invalid_argument",
        "animator_apply needs a command or a commands batch",
        { tool: "animator_apply", path: "command" },
      );
    }
    if (command.type !== SCOPED_COMMAND_TYPE) {
      const named = typeof command.type === "string" ? `"${command.type}"` : "this command";
      return new ScopeError(
        "unscoped_write",
        `strict scoped editing refuses ${named}; only ${SCOPED_COMMAND_TYPE} can be proven inside the authorized layer`,
        { tool: "animator_apply", path: "command.type" },
      );
    }
    return null;
  }

  /** True when no document is loaded yet, so one initial open is provable. */
  async function noDocumentLoaded() {
    const result = await inner.call("animator_inspect", { mode: "snapshot" });
    const envelope = envelopeOf(result);
    return !(
      result?.isError !== true &&
      envelope !== null &&
      envelope.ok === true &&
      isPlainObject(envelope.document)
    );
  }

  /**
   * Why one tool call cannot be proven to stay inside the layer scope.
   *
   * Strict scoped editing keeps reads available and lets a first document load
   * into an empty store through, because no authorization exists yet. Every
   * other call is a write this module cannot pin to the authorized clip and
   * mask, so it is refused before the store is touched.
   */
  async function strictToolRefusal(name, args) {
    if (name === "animator_apply") return strictApplyRefusal(args);
    if (name === "animator_open") {
      let loaded = true;
      try {
        loaded = !(await noDocumentLoaded());
      } catch {
        loaded = true;
      }
      if (loaded) {
        return new ScopeError(
          "unscoped_write",
          "strict scoped editing refuses to replace the loaded document; open the project through the editor instead",
          { tool: name, path: "tool" },
        );
      }
      return null;
    }
    if (READ_ONLY_TOOLS.has(name)) return null;
    return new ScopeError(
      "unscoped_write",
      `strict scoped editing only authorizes ${SCOPED_COMMAND_TYPE}; "${name}" cannot be proven to stay inside the authorized layer clip and mask`,
      { tool: name, path: "tool" },
    );
  }

  /** Decode the JSON text of one CallToolResult, or `null` when it is not JSON. */
  function envelopeOf(result) {
    if (!isPlainObject(result) || !Array.isArray(result.content)) return null;
    const first = result.content[0];
    if (!isPlainObject(first) || typeof first.text !== "string") return null;
    try {
      const parsed = JSON.parse(first.text);
      return isPlainObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  function storeFailure(envelope, message) {
    const error = isPlainObject(envelope?.error)
      ? envelope.error
      : { code: "internal_error", message };
    return refusal(error, envelope?.revision);
  }

  /** One snapshot read; the document plus the revision it was read at. */
  async function snapshot() {
    const result = await inner.call("animator_inspect", { mode: "snapshot" });
    const envelope = envelopeOf(result);
    if (result?.isError === true || envelope === null || envelope.ok !== true) {
      return { failure: storeFailure(envelope, "animator_inspect returned no snapshot") };
    }
    if (!Number.isSafeInteger(envelope.revision) || !isPlainObject(envelope.document)) {
      return {
        failure: refusal(
          { code: "internal_error", message: "animator_inspect returned no document" },
          envelope.revision,
        ),
      };
    }
    return { revision: envelope.revision, document: envelope.document };
  }

  /** The authorized clip of the current layer, or `null` when unavailable. */
  function authorizedClip() {
    return envClip;
  }

  function parseNotesArgs(args) {
    if (!isPlainObject(args)) {
      throw new ScopeError("invalid_argument", "arguments must be an object", {});
    }
    const allowed = ["mode", "clip", "cursor", "limit"];
    for (const key of Object.keys(args)) {
      if (!allowed.includes(key)) {
        throw new ScopeError(
          "invalid_argument",
          `unknown argument ${key}; mode ${INSPECT_NOTES_MODE} accepts ${allowed.slice(1).join(", ")}`,
          { path: `arguments.${key}` },
        );
      }
    }
    const clip =
      args.clip === undefined || args.clip === null ? null : requireId(args.clip, "clip");
    if (args.cursor !== undefined && args.cursor !== null && typeof args.cursor !== "string") {
      throw new ScopeError("invalid_cursor", "cursor must be a string", { path: "cursor" });
    }
    return {
      clip,
      cursor: typeof args.cursor === "string" ? args.cursor : null,
      limit: args.limit,
    };
  }

  async function notesCall(args) {
    let parsed;
    try {
      parsed = parseNotesArgs(args);
    } catch (error) {
      if (error instanceof ScopeError) return failScope(error, null);
      throw error;
    }
    let clip = parsed.clip;
    if (clip === null) {
      let resolved;
      try {
        resolved = await authorizedClip();
      } catch (error) {
        if (error instanceof ScopeError) return failScope(error, null);
        throw error;
      }
      if (resolved === null) {
        return failScope(
          new ScopeError(
            "invalid_argument",
            `mode clip_notes needs clip or ${SCOPE_CLIP_ENV}`,
            { path: "clip" },
          ),
          null,
        );
      }
      clip = resolved;
    }
    const read = await snapshot();
    if (read.failure !== undefined) return read.failure;
    let page;
    try {
      page = clipNotesPage(read.document, {
        clip,
        cursor: parsed.cursor,
        limit: parsed.limit,
        revision: read.revision,
      });
    } catch (error) {
      if (error instanceof ScopeError) return failScope(error, read.revision);
      throw error;
    }
    return succeed({ revision: read.revision, clip, ...page });
  }

  function parseKeysArgs(args) {
    if (!isPlainObject(args)) {
      throw new ScopeError("invalid_argument", "arguments must be an object", {});
    }
    const allowed = ["mode", "clip", "node", "channels", "cursor", "limit"];
    for (const key of Object.keys(args)) {
      if (!allowed.includes(key)) {
        throw new ScopeError(
          "invalid_argument",
          `unknown argument ${key}; mode ${INSPECT_KEYS_MODE} accepts ${allowed.slice(1).join(", ")}`,
          { path: `arguments.${key}` },
        );
      }
    }
    const clip =
      args.clip === undefined || args.clip === null ? null : requireId(args.clip, "clip");
    const node =
      args.node === undefined || args.node === null ? null : requireId(args.node, "node");
    if (args.cursor !== undefined && args.cursor !== null && typeof args.cursor !== "string") {
      throw new ScopeError("invalid_cursor", "cursor must be a string", { path: "cursor" });
    }
    return {
      clip,
      node,
      channels: args.channels === undefined ? null : args.channels,
      cursor: typeof args.cursor === "string" ? args.cursor : null,
      limit: args.limit,
    };
  }

  async function keysCall(args) {
    let parsed;
    try {
      parsed = parseKeysArgs(args);
    } catch (error) {
      if (error instanceof ScopeError) return failScope(error, null);
      throw error;
    }
    let clip = parsed.clip;
    if (clip === null) {
      let resolved;
      try {
        resolved = await authorizedClip();
      } catch (error) {
        if (error instanceof ScopeError) return failScope(error, null);
        throw error;
      }
      if (resolved === null) {
        return failScope(
          new ScopeError(
            "invalid_argument",
            `mode ${INSPECT_KEYS_MODE} needs clip or ${SCOPE_CLIP_ENV}`,
            { path: "clip" },
          ),
          null,
        );
      }
      clip = resolved;
    }
    const read = await snapshot();
    if (read.failure !== undefined) return read.failure;
    let page;
    try {
      page = clipKeyPage(read.document, {
        clip,
        node: parsed.node,
        channels: parsed.channels,
        cursor: parsed.cursor,
        limit: parsed.limit,
        revision: read.revision,
      });
    } catch (error) {
      if (error instanceof ScopeError) return failScope(error, read.revision);
      throw error;
    }
    return succeed({ revision: read.revision, clip, ...page });
  }

  /** Parse the opt-in `motion_delta` request on one apply. */
  function parseMotionDelta(value) {
    if (!isPlainObject(value)) {
      throw new ScopeError("invalid_argument", "motion_delta must be an object", {
        path: "motion_delta",
      });
    }
    const allowed = [
      "sample_count",
      "skin",
      "pose",
      "thresholds",
      "contact_windows",
      "joint_limits",
    ];
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) {
        throw new ScopeError("invalid_argument", `unknown motion_delta argument ${key}`, {
          path: `motion_delta.${key}`,
        });
      }
    }
    const request = {
      sample_count: requireInteger(value.sample_count, "motion_delta.sample_count", 3, 4096),
      skin:
        value.skin === undefined || value.skin === null
          ? null
          : requireId(value.skin, "motion_delta.skin"),
      pose:
        value.pose === undefined || value.pose === null
          ? null
          : requireId(value.pose, "motion_delta.pose"),
    };
    for (const name of ["thresholds", "contact_windows", "joint_limits"]) {
      if (value[name] === undefined || value[name] === null) continue;
      const wrong = name === "thresholds" ? !isPlainObject(value[name]) : !Array.isArray(value[name]);
      if (wrong) {
        throw new ScopeError("invalid_argument", `motion_delta.${name} has the wrong shape`, {
          path: `motion_delta.${name}`,
        });
      }
      request[name] = value[name];
    }
    return request;
  }

  /** One compact summary read used on either side of a correction. */
  async function summaryCall(clip, skin, request) {
    const args = { clip, skin, sample_count: request.sample_count, mode: "summary" };
    if (request.pose !== null) args.pose = request.pose;
    if (request.thresholds !== undefined) args.thresholds = request.thresholds;
    if (request.contact_windows !== undefined) args.contact_windows = request.contact_windows;
    if (request.joint_limits !== undefined) args.joint_limits = request.joint_limits;
    const result = await inner.call("animator_analyze", args);
    const envelope = envelopeOf(result);
    if (
      result?.isError === true ||
      envelope === null ||
      envelope.ok !== true ||
      !isPlainObject(envelope.summary)
    ) {
      return { failure: result };
    }
    return { revision: envelope.revision, summary: envelope.summary };
  }

  /**
   * One bounded issues page over the existing full diagnostics report.
   *
   * The full report is requested because it is the only envelope that carries
   * the findings; only a prefix is returned and the rest stays reachable through
   * the reported `detail` indices.
   */
  async function issuesCall(args) {
    let limit;
    try {
      limit =
        args.limit === undefined
          ? DEFAULT_ISSUES_LIMIT
          : requireInteger(args.limit, "limit", 1, MAX_ISSUES_LIMIT);
    } catch (error) {
      if (error instanceof ScopeError) return failScope(error, null);
      throw error;
    }
    // `target` is documented with a `motion` default and the surface applies
    // that default to every other mode, so an omitted member means motion here
    // too instead of a mismatch against the explicit form.
    const target = args.target === undefined ? "motion" : args.target;
    if (target !== "motion" && target !== "pose") {
      return failScope(
        new ScopeError(
          "invalid_argument",
          "mode issues applies only to target \"motion\" or \"pose\"",
          { path: "target" },
        ),
        null,
      );
    }
    const forwarded = { ...args, mode: "full", target };
    delete forwarded.limit;
    const result = await inner.call("animator_analyze", forwarded);
    const envelope = envelopeOf(result);
    if (result?.isError === true || envelope === null || envelope.ok !== true) return result;
    let page;
    try {
      page =
        target === "pose"
          ? poseFindingPage(envelope.report, { limit, thresholds: args.thresholds })
          : motionIssuePage(envelope.report, { limit, thresholds: args.thresholds });
    } catch (error) {
      if (error instanceof ScopeError) return failScope(error, envelope.revision);
      throw error;
    }
    return succeed({
      revision: envelope.revision,
      clip: typeof args.clip === "string" ? args.clip : (envelope.report?.clip ?? null),
      skin: args.skin ?? null,
      pose: args.pose ?? null,
      sample_count: args.sample_count ?? null,
      ...page,
    });
  }

  /**
   * Apply one correction batch with an opt-in before/after diagnostics delta.
   *
   * Both sides are existing `animator_analyze` summary reads taken around the
   * same store, so the delta is a comparison of measured values rather than a
   * new verdict. A metric without a measured side, or a finding count without
   * caller-supplied thresholds, is reported as unavailable with its reason.
   */
  async function applyWithDelta(args) {
    let request;
    try {
      request = parseMotionDelta(args.motion_delta);
    } catch (error) {
      if (error instanceof ScopeError) return failScope(error, null);
      throw error;
    }
    if (args.preview === true || args.variants !== undefined) {
      return failScope(
        new ScopeError(
          "invalid_argument",
          "motion_delta applies only to a committed apply",
          { path: "motion_delta" },
        ),
        null,
      );
    }
    const corrections = clipMotionCorrections(args);
    if (corrections.length === 0) {
      return failScope(
        new ScopeError(
          "invalid_argument",
          "motion_delta applies only to a batch that corrects one clip's motion",
          { path: "motion_delta" },
        ),
        null,
      );
    }
    const read = await snapshot();
    if (read.failure !== undefined) return read.failure;
    const clips = new Set(entriesOf(read.document, "clips").map((entry) => entry.id));
    const targets = corrections.filter((entry) => clips.has(entry.clip));
    const forwarded = { ...args };
    delete forwarded.motion_delta;
    if (targets.length === 0) return inner.call("animator_apply", forwarded);
    const skins = entriesOf(read.document, "skins").map((entry) => entry.id).filter(isId);
    const commandSkin = targets.find((entry) => entry.skin !== null)?.skin ?? null;
    const skin = request.skin ?? commandSkin ?? (skins.length === 1 ? skins[0] : null);
    if (skin === null) {
      return failScope(
        new ScopeError(
          "invalid_argument",
          "motion_delta needs skin; this document holds more than one skin",
          { path: "motion_delta.skin" },
        ),
        null,
      );
    }
    const provided = providedThresholds({ thresholds: request.thresholds });
    const missing = MOTION_THRESHOLD_FIELDS.filter((name) => !provided.includes(name));
    const before = new Map();
    for (const target of targets) {
      const measured = await summaryCall(target.clip, skin, request);
      if (measured.failure !== undefined) return measured.failure;
      before.set(target.clip, measured);
    }
    const result = await inner.call("animator_apply", forwarded);
    const envelope = envelopeOf(result);
    if (result?.isError === true || envelope === null || envelope.ok !== true) return result;
    const deltas = [];
    for (const target of targets) {
      const start = before.get(target.clip);
      const measured = await summaryCall(target.clip, skin, request);
      const entry = {
        clip: target.clip,
        skin,
        pose: request.pose,
        sample_count: request.sample_count,
        before_revision: start.revision,
        after_revision: measured.failure === undefined ? measured.revision : null,
        thresholds: { provided, missing },
        issue_metrics_available: provided.length > 0,
        issues_truncated: measured.failure === undefined && measured.summary.issues_truncated === true,
        metrics: motionDeltaMetrics(start.summary, measured.summary, {
          thresholdsProvided: provided.length > 0,
        }),
      };
      if (measured.failure !== undefined) {
        entry.error = {
          code: "motion_error",
          message: "the post-correction diagnostics did not complete",
        };
      }
      deltas.push(entry);
    }
    return textResult(JSON.stringify({ ...envelope, motion_delta: deltas }), false);
  }

  /** Parse the opt-in `motion_repair` policy on one apply and its candidate steps. */
  function parseMotionRepair(value, stepCount) {
    if (!isPlainObject(value)) {
      throw new ScopeError("invalid_argument", "motion_repair must be an object", {
        path: "motion_repair",
      });
    }
    const allowed = [
      "sample_count",
      "skin",
      "pose",
      "thresholds",
      "contact_windows",
      "joint_limits",
      "report",
      "max_steps",
      "max_rejections",
      "checkpoint",
      "restore",
      "protected_nodes",
    ];
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) {
        throw new ScopeError("invalid_argument", `unknown motion_repair argument ${key}`, {
          path: `motion_repair.${key}`
        });
      }
    }
    const request = {
      sample_count: requireInteger(value.sample_count, "motion_repair.sample_count", 3, 4096),
      skin:
        value.skin === undefined || value.skin === null
          ? null
          : requireId(value.skin, "motion_repair.skin"),
      pose:
        value.pose === undefined || value.pose === null
          ? null
          : requireId(value.pose, "motion_repair.pose"),
      thresholds: null,
      report: {},
      max_steps: Math.min(stepCount, MAX_REPAIR_STEPS),
      max_rejections: 1,
      checkpoint: null,
      restore: "on_error",
      protected_nodes: [],
    };
    for (const name of ["thresholds", "contact_windows", "joint_limits"]) {
      if (value[name] === undefined || value[name] === null) continue;
      const wrong =
        name === "thresholds" ? !isPlainObject(value[name]) : !Array.isArray(value[name]);
      if (wrong) {
        throw new ScopeError(
          "invalid_argument",
          `motion_repair.${name} has the wrong shape`,
          { path: `motion_repair.${name}` },
        );
      }
      request[name] = value[name];
    }
    if (value.report !== undefined && value.report !== null) {
      if (!isPlainObject(value.report)) {
        throw new ScopeError("invalid_argument", "motion_repair.report must be an object", {
          path: "motion_repair.report",
        });
      }
      if (
        value.report.exceptions !== undefined &&
        !Array.isArray(value.report.exceptions)
      ) {
        throw new ScopeError(
          "invalid_argument",
          "motion_repair.report.exceptions must be an array",
          { path: "motion_repair.report.exceptions" },
        );
      }
      request.report = value.report;
    }
    if (value.max_steps !== undefined && value.max_steps !== null) {
      request.max_steps = requireInteger(
        value.max_steps,
        "motion_repair.max_steps",
        1,
        MAX_REPAIR_STEPS,
      );
    }
    if (value.max_rejections !== undefined && value.max_rejections !== null) {
      request.max_rejections = requireInteger(
        value.max_rejections,
        "motion_repair.max_rejections",
        1,
        MAX_REPAIR_REJECTIONS,
      );
    }
    if (value.checkpoint !== undefined && value.checkpoint !== null) {
      if (
        typeof value.checkpoint !== "string" ||
        value.checkpoint.length < 1 ||
        value.checkpoint.length > 64
      ) {
        throw new ScopeError(
          "invalid_argument",
          "motion_repair.checkpoint must be 1 to 64 characters",
          { path: "motion_repair.checkpoint" },
        );
      }
      request.checkpoint = value.checkpoint;
    }
    if (value.restore !== undefined && value.restore !== null) {
      if (!REPAIR_RESTORE_MODES.includes(value.restore)) {
        throw new ScopeError(
          "invalid_argument",
          `motion_repair.restore must be one of ${REPAIR_RESTORE_MODES.join(", ")}`,
          { path: "motion_repair.restore" },
        );
      }
      request.restore = value.restore;
    }
    if (value.protected_nodes !== undefined && value.protected_nodes !== null) {
      if (!Array.isArray(value.protected_nodes)) {
        throw new ScopeError(
          "invalid_argument",
          "motion_repair.protected_nodes must be an array of node ids",
          { path: "motion_repair.protected_nodes" },
        );
      }
      if (value.protected_nodes.length > MAX_REPAIR_PROTECTED_NODES) {
        throw new ScopeError(
          "invalid_argument",
          `motion_repair.protected_nodes accepts at most ${MAX_REPAIR_PROTECTED_NODES} ids`,
          { path: "motion_repair.protected_nodes" },
        );
      }
      request.protected_nodes = value.protected_nodes.map((node, index) =>
        requireId(node, `motion_repair.protected_nodes[${index}]`),
      );
    }
    const provided = providedThresholds({ thresholds: request.thresholds ?? {} });
    const windows = Array.isArray(value.contact_windows) ? value.contact_windows.length : 0;
    if (provided.length === 0 && windows === 0) {
      throw new ScopeError(
        "invalid_argument",
        "motion_repair needs at least one motion threshold or contact window: a repair without measured criteria cannot judge a step",
        { path: "motion_repair.thresholds" },
      );
    }
    return request;
  }

  /** The candidate corrections one `motion_repair` apply names, in order. */
  function repairSteps(args) {
    const listed = [];
    if (isPlainObject(args.command)) listed.push({ command: args.command, path: "command" });
    if (Array.isArray(args.commands)) {
      args.commands.forEach((command, index) => {
        listed.push({ command, path: `commands[${index}]` });
      });
    }
    if (listed.length === 0) {
      throw new ScopeError(
        "invalid_argument",
        "motion_repair needs a command or a commands list",
        { path: "motion_repair" },
      );
    }
    if (listed.length > MAX_REPAIR_STEPS) {
      throw new ScopeError(
        "invalid_argument",
        `motion_repair accepts at most ${MAX_REPAIR_STEPS} steps`,
        { path: "commands", count: listed.length },
      );
    }
    return listed.map(({ command, path }) => {
      if (!isPlainObject(command)) {
        throw new ScopeError("invalid_argument", `${path} must be a command object`, {
          path,
        });
      }
      if (!CORRECTION_COMMAND_TYPES.includes(command.type)) {
        throw new ScopeError(
          "invalid_argument",
          `${path}.type "${command.type}" is not a clip motion correction`,
          { path: `${path}.type` },
        );
      }
      if (!isId(command.clip)) {
        throw new ScopeError("invalid_argument", `${path}.clip is not a valid clip id`, {
          path: `${path}.clip`,
        });
      }
      return command;
    });
  }

  /** One aggregated report read used as evidence on either side of a step. */
  async function reportCall(clip, skin, request) {
    const args = {
      clip,
      skin,
      sample_count: request.sample_count,
      mode: "report",
      report: request.report,
    };
    if (request.pose !== null) args.pose = request.pose;
    if (request.thresholds !== null) args.thresholds = request.thresholds;
    if (request.contact_windows !== undefined) args.contact_windows = request.contact_windows;
    if (request.joint_limits !== undefined) args.joint_limits = request.joint_limits;
    const result = await inner.call("animator_analyze", args);
    const envelope = envelopeOf(result);
    if (
      result?.isError === true ||
      envelope === null ||
      envelope.ok !== true ||
      !isPlainObject(envelope.report)
    ) {
      return { failure: result };
    }
    return {
      revision: envelope.revision,
      report: envelope.report,
      metrics: repairReportMetrics(envelope.report),
      bytes: Buffer.byteLength(result.content[0].text, "utf8"),
    };
  }

  /**
   * Apply a list of clip corrections one at a time, keeping only measured wins.
   *
   * Every step is committed against the revision the previous measurement
   * returned, then re-measured with the same aggregated report the before side
   * used. A step that regresses or changes nothing is undone in the same call
   * rather than left behind, so a refused attempt never silently edits the
   * document. The loop stops on a configured step or rejection budget, on a
   * step without measurable improvement, on a lock or protected node covering
   * the clip, on a stale revision, and on any store or measurement failure.
   * Declared exceptions are sent on every measurement, so a stylization the
   * caller accepted is neither counted as a defect nor removed by a repair.
   *
   * @param {object} args One `animator_apply` argument object with `motion_repair`.
   * @returns {Promise<object>} The MCP text envelope with the bounded repair report.
   */
  async function applyWithRepair(args) {
    if (!isPlainObject(args)) {
      return failScope(new ScopeError("invalid_argument", "arguments must be an object", {}), null);
    }
    if (args.preview === true || args.variants !== undefined) {
      return failScope(
        new ScopeError("invalid_argument", "motion_repair applies only to a committed apply", {
          path: "motion_repair",
        }),
        null,
      );
    }
    if (args.motion_delta !== undefined && args.motion_delta !== null) {
      return failScope(
        new ScopeError(
          "invalid_argument",
          "motion_repair and motion_delta are mutually exclusive",
          { path: "motion_repair" },
        ),
        null,
      );
    }
    if (args.sample !== undefined && args.sample !== null) {
      return failScope(
        new ScopeError("invalid_argument", "motion_repair applies only to a committed apply", {
          path: "motion_repair",
        }),
        null,
      );
    }
    let request;
    let candidates;
    try {
      candidates = repairSteps(args);
      request = parseMotionRepair(args.motion_repair, candidates.length);
    } catch (error) {
      if (error instanceof ScopeError) return failScope(error, null);
      throw error;
    }
    const read = await snapshot();
    if (read.failure !== undefined) return read.failure;
    if (
      args.base_revision !== undefined &&
      Number.isSafeInteger(args.base_revision) &&
      args.base_revision !== read.revision
    ) {
      return failScope(
        new ScopeError(
          "stale_revision",
          `base_revision ${args.base_revision} is not the current revision ${read.revision}`,
          { path: "base_revision", expected: args.base_revision, actual: read.revision },
        ),
        read.revision,
      );
    }
    const known = new Set(entriesOf(read.document, "clips").map((entry) => entry.id));
    const unknown = candidates.find((step) => !known.has(step.clip));
    if (unknown !== undefined) {
      return failScope(
        new ScopeError("unknown_clip", `no clip has id "${unknown.clip}"`, { clip: unknown.clip }),
        read.revision,
      );
    }
    const targets = [...new Set(candidates.map((step) => step.clip))];
    const skins = entriesOf(read.document, "skins").map((entry) => entry.id).filter(isId);
    const commandSkin = candidates.find((step) => isId(step.skin))?.skin ?? null;
    const skin = request.skin ?? commandSkin ?? (skins.length === 1 ? skins[0] : null);
    if (skin === null) {
      return failScope(
        new ScopeError(
          "invalid_argument",
          "motion_repair needs skin; this document holds more than one skin",
          { path: "motion_repair.skin" },
        ),
        read.revision,
      );
    }
    for (const clip of targets) {
      const protectedEntries = repairClipBlockers(
        read.document,
        clip,
        request.protected_nodes,
      );
      if (protectedEntries.length > 0) {
        return failScope(
          new ScopeError(
            "locked",
            `clip "${clip}" holds protected keys the correction would rewrite`,
            { clip, protected: protectedEntries },
          ),
          read.revision,
        );
      }
    }
    if (request.checkpoint !== null) {
      const saved = await inner.call("animator_checkpoint", {
        operation: "save",
        name: request.checkpoint,
        base_revision: read.revision,
      });
      const savedEnvelope = envelopeOf(saved);
      if (saved?.isError === true || savedEnvelope === null || savedEnvelope.ok !== true) {
        return refusal(
          isPlainObject(savedEnvelope?.error)
            ? savedEnvelope.error
            : { code: "checkpoint_failed", message: "the checkpoint was not saved" },
          read.revision,
        );
      }
    }
    const initial = new Map();
    const current = new Map();
    let beforeBytes = 0;
    for (const clip of targets) {
      const measured = await reportCall(clip, skin, request);
      if (measured.failure !== undefined) return measured.failure;
      initial.set(clip, measured);
      current.set(clip, measured);
      beforeBytes += measured.bytes;
    }
    const verdicts = [];
    let revision = read.revision;
    let accepted = 0;
    let rejected = 0;
    let stop = { reason: "exhausted", detail: null };
    let pendingFrom = candidates.length;
    let message = null;
    let undoFailed = false;
    for (const [index, step] of candidates.entries()) {
      if (accepted >= request.max_steps) {
        stop = { reason: "budget", detail: "max_steps" };
        pendingFrom = index;
        break;
      }
      if (rejected >= request.max_rejections) {
        stop = { reason: "budget", detail: "max_rejections" };
        pendingFrom = index;
        break;
      }
      const start = current.get(step.clip);
      const applied = await inner.call("animator_apply", { base_revision: revision, command: step });
      const appliedEnvelope = envelopeOf(applied);
      if (applied?.isError === true || appliedEnvelope === null || appliedEnvelope.ok !== true) {
        const error = isPlainObject(appliedEnvelope?.error)
          ? appliedEnvelope.error
          : { code: "internal_error", message: "the correction did not apply" };
        stop = {
          reason: error.code === "stale_revision" ? "stale_revision" : "error",
          detail: typeof error.code === "string" ? error.code : "error",
        };
        message = typeof error.message === "string" ? error.message : null;
        pendingFrom = index;
        break;
      }
      revision = appliedEnvelope.revision;
      const measured = await reportCall(step.clip, skin, request);
      if (measured.failure !== undefined) {
        stop = { reason: "error", detail: "motion_error" };
        message = "the post-step diagnostics did not complete";
        pendingFrom = index + 1;
        break;
      }
      const verdict = repairStepVerdict(start.metrics, measured.metrics);
      if (verdict.verdict === "improved") {
        accepted += 1;
        current.set(step.clip, measured);
        verdicts.push({
          index,
          type: step.type,
          clip: step.clip,
          verdict: verdict.verdict,
          reason: verdict.reason,
          before_revision: start.revision,
          after_revision: measured.revision,
          before: start.metrics,
          after: measured.metrics,
          metrics: appliedEnvelope.metrics ?? null,
        });
        continue;
      }
      const undone = await inner.call("animator_undo", { base_revision: revision });
      const undoneEnvelope = envelopeOf(undone);
      const undoneOk =
        undone?.isError !== true && undoneEnvelope !== null && undoneEnvelope.ok === true;
      if (undoneOk) {
        revision = undoneEnvelope.revision;
        // The undo put the document back before this step, so the evidence
        // the reply reports for the clip is the pre-step measurement again.
        current.set(step.clip, start);
      }
      rejected += 1;
      verdicts.push({
        index,
        type: step.type,
        clip: step.clip,
        verdict: verdict.verdict,
        reason: verdict.reason,
        before_revision: start.revision,
        after_revision: measured.revision,
        before: start.metrics,
        after: measured.metrics,
        metrics: appliedEnvelope.metrics ?? null,
        undone: undoneOk,
      });
      if (!undoneOk) {
        undoFailed = true;
        stop = { reason: "error", detail: "undo_failed" };
        message = "the rejected correction could not be undone";
        pendingFrom = index + 1;
        break;
      }
      if (verdict.verdict === "no_improvement") {
        stop = { reason: "no_improvement", detail: verdict.reason };
        pendingFrom = index + 1;
        break;
      }
      stop = { reason: "regression", detail: verdict.reason };
      pendingFrom = index + 1;
    }
    if (stop.reason === "regression" && pendingFrom >= candidates.length) {
      stop = { reason: "exhausted", detail: null };
    }
    let restored = false;
    let restoreError = null;
    const failureStop = stop.reason === "error" || stop.reason === "stale_revision";
    const rejectionStop =
      stop.reason === "regression" ||
      stop.reason === "no_improvement" ||
      stop.reason === "budget";
    const wantsRestore =
      request.checkpoint !== null &&
      (failureStop || undoFailed
        ? request.restore !== "never"
        : rejectionStop && request.restore === "always");
    if (wantsRestore) {
      const restoredCall = await inner.call("animator_checkpoint", {
        operation: "restore",
        name: request.checkpoint,
        base_revision: revision,
      });
      const restoredEnvelope = envelopeOf(restoredCall);
      if (
        restoredCall?.isError !== true &&
        restoredEnvelope !== null &&
        restoredEnvelope.ok === true
      ) {
        restored = true;
        revision = restoredEnvelope.revision;
        for (const [clip, measured] of initial) current.set(clip, measured);
      } else {
        restoreError = isPlainObject(restoredEnvelope?.error)
          ? restoredEnvelope.error
          : { code: "restore_failed", message: "the checkpoint was not restored" };
      }
    }
    let afterBytes = 0;
    const evidence = [];
    for (const clip of targets) {
      const start = initial.get(clip);
      const end = current.get(clip);
      afterBytes += end.bytes;
      evidence.push({
        clip,
        before_revision: start.revision,
        after_revision: end.revision,
        before: start.metrics,
        after: end.metrics,
        report_bytes: { before: start.bytes, after: end.bytes },
      });
    }
    const unresolved = { total: 0, returned: 0, truncated: false, issues: [] };
    for (const clip of targets) {
      const page = repairUnresolvedIssues(current.get(clip).report);
      unresolved.total += page.total;
      for (const issue of page.issues) {
        if (unresolved.issues.length >= MAX_REPAIR_UNRESOLVED) break;
        unresolved.issues.push({ clip, ...issue });
      }
    }
    unresolved.returned = unresolved.issues.length;
    unresolved.truncated = unresolved.returned < unresolved.total;
    const provided = providedThresholds({ thresholds: request.thresholds ?? {} });
    const missing = MOTION_THRESHOLD_FIELDS.filter((name) => !provided.includes(name));
    const intentional = evidence.reduce((sum, entry) => sum + entry.after.intentional, 0);
    return succeed({
      revision,
      repair: {
        stop: stop.reason,
        detail: stop.detail,
        message,
        skin,
        pose: request.pose,
        sample_count: request.sample_count,
        thresholds: { provided, missing },
        exception_count: Array.isArray(request.report.exceptions)
          ? request.report.exceptions.length
          : 0,
        intentional_finding_count: intentional,
        budget: { max_steps: request.max_steps, max_rejections: request.max_rejections },
        checkpoint: request.checkpoint,
        restore: request.restore,
        restored,
        restore_error: restoreError,
        accepted,
        rejected,
        steps: verdicts,
        pending: candidates.slice(pendingFrom).map((step, offset) => ({
          index: pendingFrom + offset,
          type: step.type,
          clip: step.clip,
        })),
        clips: evidence,
        report_bytes: { before: beforeBytes, after: afterBytes },
        unresolved,
      },
    });
  }


  async function scopedApply(args) {
    let scoped;
    try {
      assertUnmixedBatch(args);
      scoped = scopedCommandsOf(args);
    } catch (error) {
      if (error instanceof ScopeError) return failScope(error, null);
      throw error;
    }
    if (scoped === null) return null;
    let clip;
    try {
      clip = await authorizedClip();
    } catch (error) {
      if (error instanceof ScopeError) return failScope(error, null);
      throw error;
    }
    if (clip === null) {
      return failScope(
        new ScopeError(
          "scope_unavailable",
          `no authorized layer clip is configured; set ${SCOPE_CLIP_ENV}`,
          { path: "scope" },
        ),
        null,
      );
    }
    const read = await snapshot();
    if (read.failure !== undefined) return read.failure;
    let scope;
    try {
      scope = resolveClipScope(read.document, clip);
      for (const entry of scoped) assertCommandInScope(entry.command, scope, read.document);
    } catch (error) {
      if (error instanceof ScopeError) return failScope(error, read.revision);
      throw error;
    }
    return null;
  }

  return {
    async call(name, args) {
      if (strict) {
        let refused = null;
        try {
          refused = await strictToolRefusal(name, args);
        } catch (error) {
          if (error instanceof ScopeError) return failScope(error, null);
          throw error;
        }
        if (refused !== null) return failScope(refused, null);
      }
      if (name === "animator_analyze" && isPlainObject(args) && args.mode === ANALYZE_ISSUES_MODE) {
        return issuesCall(args);
      }
      if (name === "animator_inspect" && isPlainObject(args) && args.mode === INSPECT_NOTES_MODE) {
        return notesCall(args);
      }
      if (name === "animator_inspect" && isPlainObject(args) && args.mode === INSPECT_KEYS_MODE) {
        return keysCall(args);
      }
      if (name === "animator_apply") {
        const refused = await scopedApply(args);
        if (refused !== null) return refused;
      }
      if (
        name === "animator_apply" &&
        isPlainObject(args) &&
        args.motion_repair !== undefined &&
        args.motion_repair !== null
      ) {
        return applyWithRepair(args);
      }
      if (
        name === "animator_apply" &&
        isPlainObject(args) &&
        args.motion_delta !== undefined &&
        args.motion_delta !== null
      ) {
        return applyWithDelta(args);
      }
      return inner.call(name, args);
    },
    ...(typeof inner.close === "function" ? { close: () => inner.close() } : {}),
  };
}
