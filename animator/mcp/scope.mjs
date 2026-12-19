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
  "animator_preview",
  "animator_screenshot",
  "animator_export_video",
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
 * @param {{call: Function, close?: Function}} owner Document owner (standalone or bridge).
 * @param {{mode?: string, env?: Record<string, string|undefined>}} [options]
 *   Transport mode and environment; bridge resolves the scope from the editor.
 * @returns {{call: (name: string, args: object) => Promise<object>, close?: Function}}
 */
export function composeScope(owner, { mode = "standalone", env = {} } = {}) {
  if (owner === null || typeof owner !== "object" || typeof owner.call !== "function") {
    throw new TypeError("composeScope(owner) requires an owner with { call }");
  }
  const inner = owner;
  const bridge = mode === "bridge";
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
  async function authorizedClip() {
    if (!bridge) return envClip;
    const result = await inner.call("animator_view", {});
    const envelope = envelopeOf(result);
    if (result?.isError === true || envelope === null || envelope.ok !== true) {
      throw new ScopeError(
        "scope_unavailable",
        "the editor selection is unavailable; open a clip before a scoped edit",
        { path: "scope" },
      );
    }
    const clip = isPlainObject(envelope.view) ? envelope.view.clip : null;
    return isId(clip) ? clip : null;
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
            bridge
              ? "mode clip_notes needs clip or a selected editor clip"
              : `mode clip_notes needs clip or ${SCOPE_CLIP_ENV}`,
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
            bridge
              ? `mode ${INSPECT_KEYS_MODE} needs clip or a selected editor clip`
              : `mode ${INSPECT_KEYS_MODE} needs clip or ${SCOPE_CLIP_ENV}`,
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
          bridge
            ? "no clip is selected in the editor; a scoped edit needs an authorized layer"
            : `no authorized layer clip is configured; set ${SCOPE_CLIP_ENV}`,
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
      return inner.call(name, args);
    },
    ...(typeof inner.close === "function" ? { close: () => inner.close() } : {}),
  };
}
