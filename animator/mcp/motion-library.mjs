// Standalone motion library over the stdio MCP server.
//
// This module owns one additive, standalone-only tool,
// `animator_motion_library`, and a file-backed store for editable motion
// snapshots. It is the private-session counterpart of the bridge-only
// `animator_library`: same idea, same provenance, but no browser, no bundled
// catalog and no IndexedDB. The connected editor keeps its own tool and store.
//
// One entry keeps the selected clip id together with the source document
// snapshot it was authored in, so a later transfer resolves the same rig and
// node ids instead of a detached copy. The snapshot is opaque RON text: this
// module never rewrites it, so every key, track, event, constraint and mask the
// document carried survives a save and a read unchanged. No image or attachment
// pixel is stored.
//
// Files live below one host-configured root, never at a tool-supplied path:
//
//     AVENGINE_ANIMATOR_MCP_PROJECT_ROOT=/absolute/project/root
//     <root>/.animator/motion-library/index.json
//     <root>/.animator/motion-library/payloads/<entry id>.json
//
// The variable is the whole opt-in, the same one the standalone project tool
// uses, so a later shared root context needs no migration. Unset, empty or
// relative leaves every read and write off: the tool answers
// `library_unavailable` and no other tool changes. An entry id is generated or
// matched against `[a-z0-9][a-z0-9_-]{0,127}`, so no argument can name a file,
// climb out of the library directory or address anything outside it. The
// library directory itself is canonicalized once per call and compared against
// the canonical root, so a symlink cannot move it either.
//
// Metadata lives in `index.json` and every snapshot body in its own payload
// file, so listing never reads a snapshot. A write replaces the index with one
// atomic rename, and every payload the same way, so a reader sees the old set or
// the new one and never a half-written entry. Each record carries
// `record_version` so a future schema can migrate entries instead of guessing at
// their shape.
//
// Two stdio servers may share one store, so every mutation runs under one
// exclusive `index.lock`: `open(..., "wx")` is atomic, a caller retries with
// jitter while the lock is held, and a lock older than the stale window is
// broken so a crashed holder cannot wedge the library. Inside the lock the index
// is read, checked and rewritten; the rewrite carries the index `revision` it
// read and refuses to rename over a newer one, so a save and a remove that start
// together serialize instead of dropping each other's entry. When an index write
// fails, the payload it already wrote is restored or removed, so no entry is
// ever half applied and a reopen sees exactly one of the two states.
//
// Collisions are refused rather than resolved silently: a second entry for the
// same label is `duplicate_label` unless the call passes `overwrite`, an entry
// id that already exists is `duplicate_id`, and an `expected_updated_at` or
// `updated_at` pin that no longer matches the stored entry is `conflict`, so a
// stale caller never replaces a newer motion.
//
// The transfer action is the same retarget the editor runs: it reads the stored
// snapshot, suggests a source-to-target joint map the caller may override, bakes
// active source modifiers through the same runtime command when `bake_fps` is
// supplied, then inserts the returned clip as exactly one `replace_document` at
// the caller's `base_revision`. A stale revision, a duplicate target clip id, an
// unmappable joint or an unsupported constraint chain writes nothing.
//
// `included_nodes` mirrors the editor's partial transfer: only the selected
// source joints contribute transform tracks, their ancestors are still mapped
// so hierarchy validation holds, tracks outside the selection may stay
// unmapped, and a masked source clip is refused rather than silently unmasked.

import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

/** The additive standalone tool this module implements. */
export const MOTION_LIBRARY_TOOL = "animator_motion_library";

/** Environment variable naming the absolute allowed project root. */
export const MOTION_LIBRARY_ROOT_ENV = "AVENGINE_ANIMATOR_MCP_PROJECT_ROOT";

/** Directory below the root that holds the store, as path segments. */
export const MOTION_LIBRARY_SEGMENTS = Object.freeze([".animator", "motion-library"]);

/** The library directory relative to the configured root, for diagnostics. */
export const MOTION_LIBRARY_DIRECTORY = MOTION_LIBRARY_SEGMENTS.join("/");

/** Actions the tool serves, in the order it documents them. */
export const MOTION_LIBRARY_ACTIONS = Object.freeze([
  "context",
  "list",
  "read",
  "save",
  "apply",
  "remove",
]);

/** Categories an entry may carry; the same list the editor offers. */
export const MOTION_CATEGORIES = Object.freeze([
  "idle",
  "walk",
  "run",
  "attack",
  "hit",
  "death",
  "jump",
  "other",
]);

/** Schema version of `index.json`. */
export const MOTION_LIBRARY_SCHEMA_VERSION = 1;

/** Shape version stamped on every stored record. */
export const MOTION_RECORD_VERSION = 1;

/** Largest accepted number of stored entries. */
export const MAX_ENTRIES = 256;

/** Largest accepted source snapshot, in UTF-8 bytes. */
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

/** Largest accepted total of every stored snapshot, in UTF-8 bytes. */
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

/** Largest accepted label. */
export const MAX_LABEL_CHARS = 120;

/** Largest accepted clip id. */
export const MAX_CLIP_CHARS = 256;

/** Largest accepted file name recorded as provenance. */
export const MAX_FILE_NAME_CHARS = 512;

/** Largest accepted search query. */
export const MAX_QUERY_CHARS = 200;

/** Largest accepted page size. */
export const MAX_LIMIT = 50;

/** Default page size for `list`. */
export const DEFAULT_LIMIT = 20;

/** Largest accepted number of unaffected joints reported by `apply`. */
const MAX_REPORTED_JOINTS = 32;

/** Entry ids this module generates and accepts. */
const ENTRY_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/;

const INDEX_FILE = "index.json";
const PAYLOAD_DIRECTORY = "payloads";

/** The one file that serialises index writes across processes. */
const LOCK_FILE = "index.lock";

/** How long one mutation waits for the store lock before `library_busy`. */
const LOCK_WAIT_MS = 5_000;

/** A lock older than this was left by a process that died while holding it. */
const LOCK_STALE_MS = 30_000;

/** Base retry interval while another process holds the lock. */
const LOCK_RETRY_MS = 5;

/** Largest accepted partial-transfer selection. */
const MAX_INCLUDED_NODES = 512;

/** One explicit library failure that maps to a stable MCP error code. */
export class LibraryError extends Error {
  /**
   * @param {string} code Stable error code.
   * @param {string} message Human-readable explanation.
   * @param {object} [details] Extra fields merged into the error body.
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "LibraryError";
    this.code = code;
    this.details = details;
  }
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function integer(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** The category a clip id suggests, matching the editor's own mapping. */
export function categoryOf(clipId) {
  const words = String(clipId).toLowerCase().split(/[^a-z]+/);
  return MOTION_CATEGORIES.find((category) => words.includes(category)) ?? "other";
}

// ---------------------------------------------------------------------------
// Filesystem store
// ---------------------------------------------------------------------------

/**
 * Resolve the canonical library directory below the configured root.
 *
 * @param {Record<string, string|undefined>} env Environment variables.
 * @param {{create?: boolean}} [options] Create the directory when it is missing.
 * @returns {Promise<string>} Canonical library directory.
 */
async function libraryDirectory(env, { create = false } = {}) {
  const configured = env[MOTION_LIBRARY_ROOT_ENV];
  if (typeof configured !== "string" || configured.trim().length === 0) {
    throw new LibraryError(
      "library_unavailable",
      `set ${MOTION_LIBRARY_ROOT_ENV} to an absolute directory to enable the motion library`,
    );
  }
  if (!path.isAbsolute(configured)) {
    throw new LibraryError(
      "library_unavailable",
      `${MOTION_LIBRARY_ROOT_ENV} must be an absolute directory`,
    );
  }
  let root;
  try {
    root = await realpath(configured);
  } catch {
    throw new LibraryError(
      "library_unavailable",
      `${MOTION_LIBRARY_ROOT_ENV} does not name an existing directory`,
    );
  }
  const rootStat = await stat(root).catch(() => null);
  if (rootStat === null || !rootStat.isDirectory()) {
    throw new LibraryError(
      "library_unavailable",
      `${MOTION_LIBRARY_ROOT_ENV} does not name an existing directory`,
    );
  }
  const expected = path.join(root, ...MOTION_LIBRARY_SEGMENTS);
  if (create) {
    await mkdir(path.join(expected, PAYLOAD_DIRECTORY), { recursive: true }).catch((error) => {
      throw new LibraryError("library_unavailable", `cannot create the library: ${error.message}`);
    });
  }
  const canonical = await realpath(expected).catch(() => null);
  if (canonical === null) {
    if (create) throw new LibraryError("library_unavailable", "cannot create the library directory");
    // A missing library directory is an empty library, not an error: nothing
    // has been saved below this root yet.
    return expected;
  }
  if (canonical !== expected) {
    throw new LibraryError(
      "library_unavailable",
      "the library directory resolves outside the configured root",
    );
  }
  return canonical;
}

/**
 * Read one JSON file, treating a missing file as `undefined`.
 *
 * @param {string} file Absolute path below the library directory.
 * @returns {Promise<unknown|undefined>} Parsed body or `undefined`.
 */
async function readJson(file) {
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return undefined;
    throw new LibraryError("library_unavailable", `cannot read ${path.basename(file)}: ${error.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new LibraryError(
      "library_corrupt",
      `${path.basename(file)} is not valid JSON; move it aside to rebuild the library`,
    );
  }
}

/**
 * Replace one file atomically: write a temporary sibling, then rename.
 *
 * @param {string} file Absolute target path.
 * @param {string} body File text.
 * @returns {Promise<void>}
 */
async function writeJsonAtomically(file, body) {
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, body, "utf8");
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw new LibraryError("library_unavailable", `cannot write ${path.basename(file)}: ${error.message}`);
  }
}

/** Read the entry index, or an empty index when nothing was saved yet. */
async function readIndex(directory) {
  const body = await readJson(path.join(directory, INDEX_FILE));
  if (body === undefined) {
    return { record_version: MOTION_LIBRARY_SCHEMA_VERSION, revision: 0, entries: [] };
  }
  if (!isPlainObject(body) || !Array.isArray(body.entries)) {
    throw new LibraryError("library_corrupt", `${INDEX_FILE} has an unexpected shape`);
  }
  if (body.record_version !== MOTION_LIBRARY_SCHEMA_VERSION) {
    throw new LibraryError(
      "unsupported_version",
      `${INDEX_FILE} uses record version ${String(body.record_version)}`,
    );
  }
  return {
    record_version: MOTION_LIBRARY_SCHEMA_VERSION,
    revision: integer(body.revision) ? body.revision : 0,
    entries: body.entries,
  };
}

/**
 * Write the entry index atomically, but only over the revision it was read at.
 *
 * The compare happens immediately before the rename, so a writer that lost the
 * race fails with `conflict` instead of replacing a newer entry set.
 *
 * @param {string} directory Canonical library directory.
 * @param {object[]} entries Replacement entry list.
 * @param {number} revision Index revision the caller read.
 * @returns {Promise<number>} Revision of the written index.
 */
async function writeIndex(directory, entries, revision, hooks = {}) {
  const current = await readIndex(directory);
  if (current.revision !== revision) {
    throw new LibraryError("conflict", "the index changed while it was being written; list it again", {
      expected: revision,
      actual: current.revision,
    });
  }
  if (typeof hooks.beforeIndexWrite === "function") {
    await hooks.beforeIndexWrite({ directory, entries, revision });
  }
  const body = {
    record_version: MOTION_LIBRARY_SCHEMA_VERSION,
    revision: revision + 1,
    entries,
  };
  await writeJsonAtomically(path.join(directory, INDEX_FILE), `${JSON.stringify(body)}\n`);
  return revision + 1;
}

function pause(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Run one mutation under the store's exclusive lock.
 *
 * The lock is a file created with `wx`, which is one atomic step even when two
 * processes race. Waiters retry with a little jitter, and a lock older than the
 * stale window is removed so a crashed holder cannot block the library forever.
 *
 * @template T
 * @param {string} directory Canonical library directory.
 * @param {() => Promise<T>} task Mutation to run while the lock is held.
 * @returns {Promise<T>} Task result.
 */
async function withIndexLock(directory, task) {
  const lockFile = path.join(directory, LOCK_FILE);
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    let handle;
    try {
      handle = await open(lockFile, "wx");
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw new LibraryError("library_unavailable", `cannot lock the library: ${error.message}`);
      }
      const held = await stat(lockFile).catch(() => null);
      if (held === null) continue;
      if (Date.now() - held.mtimeMs > LOCK_STALE_MS) {
        await unlink(lockFile).catch(() => {});
        continue;
      }
      if (Date.now() >= deadline) {
        throw new LibraryError("library_busy", "another process is writing the library", {
          waited_ms: LOCK_WAIT_MS,
        });
      }
      await pause(LOCK_RETRY_MS + Math.floor(Math.random() * LOCK_RETRY_MS));
      continue;
    }
    try {
      await handle.writeFile(`${process.pid} ${Date.now()}\n`, "utf8");
      return await task();
    } finally {
      await handle.close().catch(() => {});
      await unlink(lockFile).catch(() => {});
    }
  }
}

/** The public metadata of one stored entry: never the snapshot body. */
function publicEntry(entry) {
  return {
    id: entry.id,
    record_version: entry.record_version,
    label: entry.label,
    category: entry.category,
    clip_id: entry.clip_id,
    source_file_name: entry.source_file_name,
    source_bytes: entry.source_bytes,
    summary: entry.summary,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
  };
}

/** Entries newest first, with the id as a stable tie-break. */
function byRecency(entries) {
  return [...entries].sort(
    (left, right) => right.updated_at - left.updated_at || left.id.localeCompare(right.id),
  );
}

/**
 * Read one payload record by entry id.
 *
 * @param {string} directory Canonical library directory.
 * @param {object} entry Index metadata to read for.
 * @returns {Promise<{format: string, file_name: string|null, ron: string}>} Snapshot.
 */
async function readPayload(directory, entry) {
  const body = await readJson(path.join(directory, PAYLOAD_DIRECTORY, `${entry.id}.json`));
  if (body === undefined) {
    throw new LibraryError("not_found", `entry ${entry.id} has no stored snapshot`);
  }
  const document = isPlainObject(body) ? body.document : undefined;
  if (!isPlainObject(document) || !text(document.ron) || document.format !== "ron") {
    throw new LibraryError("corrupt_record", `entry ${entry.id} has an unreadable snapshot`);
  }
  return document;
}

/** Refuse a pin that no longer describes the stored entry. */
function checkPin(entry, pinned) {
  if (pinned === undefined) return;
  if (pinned !== entry.updated_at) {
    throw new LibraryError("conflict", "the saved entry changed; list it again", {
      id: entry.id,
      expected: pinned,
      actual: entry.updated_at,
    });
  }
}

/**
 * Save one snapshot, honouring label and id collisions.
 *
 * @param {string} directory Canonical library directory.
 * @param {object} input New record fields.
 * @param {{overwrite?: boolean, expected_updated_at?: number, now?: number}} options Collision policy.
 * @returns {Promise<{entry: object, created: boolean, replaced_id: string|null, revision: number}>} Result.
 */
async function saveEntry(directory, input, options) {
  return withIndexLock(directory, () => saveEntryLocked(directory, input, options));
}

/** One save, holding the store lock. */
async function saveEntryLocked(
  directory,
  input,
  { overwrite = false, expected_updated_at, generated_id = false, now = Date.now(), hooks = {} },
) {
  const index = await readIndex(directory);
  const labelKey = input.label.trim().toLowerCase();
  const sameLabel = index.entries.find((entry) => entry.label_key === labelKey);
  const sameId = index.entries.find((entry) => entry.id === input.id);
  if (sameId !== undefined && sameId !== sameLabel) {
    throw new LibraryError("duplicate_id", `entry ${input.id} already exists`, {
      existing_id: sameId.id,
    });
  }
  let replaced = null;
  if (sameLabel !== undefined) {
    if (!overwrite) {
      throw new LibraryError("duplicate_label", `an entry is already labelled ${input.label}`, {
        existing_id: sameLabel.id,
        existing_label: sameLabel.label,
      });
    }
    checkPin(sameLabel, expected_updated_at);
    replaced = sameLabel;
  } else if (expected_updated_at !== undefined) {
    throw new LibraryError("conflict", "no entry matches expected_updated_at", {
      id: input.id,
    });
  }
  if (index.entries.length >= MAX_ENTRIES && replaced === null) {
    throw new LibraryError("library_full", `the library holds at most ${MAX_ENTRIES} entries`, {
      limit: MAX_ENTRIES,
    });
  }

  const snapshotBytes = Buffer.byteLength(input.ron, "utf8");
  if (snapshotBytes > MAX_SNAPSHOT_BYTES) {
    throw new LibraryError(
      "snapshot_too_large",
      `the snapshot is ${snapshotBytes} bytes; the limit is ${MAX_SNAPSHOT_BYTES}`,
      { bytes: snapshotBytes, limit: MAX_SNAPSHOT_BYTES },
    );
  }
  let storedBytes = 0;
  for (const entry of index.entries) {
    if (replaced !== null && entry.id === replaced.id) continue;
    storedBytes += entry.source_bytes;
  }
  if (storedBytes + snapshotBytes > MAX_TOTAL_BYTES) {
    throw new LibraryError(
      "library_full",
      `the library holds at most ${MAX_TOTAL_BYTES} bytes of snapshots`,
      { limit: MAX_TOTAL_BYTES },
    );
  }

  const previous = replaced ?? index.entries.find((entry) => entry.id === input.id);
  const at = Math.max(now, (previous?.updated_at ?? now) + 1);
  // An overwrite of the label keeps the entry that owns it: its id is the
  // stable address a caller already holds, so only an explicit id may move.
  const entry = {
    id: replaced !== null && generated_id ? replaced.id : input.id,
    record_version: MOTION_RECORD_VERSION,
    label: input.label.trim(),
    label_key: labelKey,
    category: input.category,
    clip_id: input.clip_id,
    source_file_name: input.file_name ?? null,
    source_bytes: snapshotBytes,
    summary: input.summary,
    created_at: previous?.created_at ?? now,
    updated_at: at,
  };
  const payload = {
    record_version: MOTION_RECORD_VERSION,
    document: { format: "ron", file_name: input.file_name ?? null, ron: input.ron },
  };
  const payloadFile = path.join(directory, PAYLOAD_DIRECTORY, `${entry.id}.json`);
  // An overwrite keeps the bytes it replaces until the index points at the new
  // ones, so a failed index write leaves the stored entry exactly as it was.
  const replacing = replaced !== null && replaced.id === entry.id;
  const previousPayload = replacing
    ? await readFile(payloadFile, "utf8").catch(() => undefined)
    : undefined;
  try {
    await writeJsonAtomically(payloadFile, `${JSON.stringify(payload)}\n`);
    const entries =
      replaced === null
        ? [...index.entries, entry]
        : index.entries.map((item) => (item.id === replaced.id ? entry : item));
    const revision = await writeIndex(directory, entries, index.revision, hooks);
    return {
      entry: publicEntry(entry),
      created: replaced === null,
      replaced_id: replaced?.id ?? null,
      revision,
    };
  } catch (error) {
    if (previousPayload === undefined) await unlink(payloadFile).catch(() => {});
    else await writeFile(payloadFile, previousPayload, "utf8").catch(() => {});
    throw error;
  }
}

/**
 * Source joints a partial transfer needs: the explicit selection plus every
 * ancestor, exactly like the editor's transfer options.
 *
 * Ancestors are mapped so hierarchy validation still holds, but only the
 * selected joints contribute transform tracks.
 *
 * @param {ReadonlyArray<{id: string, parent?: string|null}>} nodes Source skeleton.
 * @param {ReadonlyArray<string>} included Selected source joint ids.
 * @returns {Set<string>} Selected joints and their ancestors.
 */
function ancestorSelection(nodes, included) {
  const parentOf = new Map(nodes.map((joint) => [joint.id, joint.parent ?? null]));
  const required = new Set();
  for (const id of included) {
    let cursor = id;
    while (parentOf.has(cursor) && !required.has(cursor)) {
      required.add(cursor);
      cursor = parentOf.get(cursor);
    }
  }
  return required;
}

// ---------------------------------------------------------------------------
// Joint mapping
// ---------------------------------------------------------------------------

// Bigram keys are checked before single tokens, so `upper_leg` resolves to the
// thigh before the generic `leg`. The rank orders generically named torso
// joints: `pelvis` is the body root, `chest` sits above it. This is the editor's
// `jointMap.ts` table; the two must agree or the same project would map
// differently in the browser and over stdio.
const JOINT_ROLE = {
  upperleg: { role: "thigh", rank: 0 },
  lowerleg: { role: "shin", rank: 0 },
  upperarm: { role: "upperarm", rank: 0 },
  lowerarm: { role: "forearm", rank: 0 },
  shoulderpad: { role: "shoulderpad", rank: 0 },
  root: { role: "root", rank: 0 },
  pelvis: { role: "torso", rank: 0 },
  hip: { role: "torso", rank: 0 },
  hips: { role: "torso", rank: 0 },
  body: { role: "torso", rank: 0 },
  torso: { role: "torso", rank: 0 },
  spine: { role: "torso", rank: 1 },
  chest: { role: "torso", rank: 2 },
  head: { role: "head", rank: 0 },
  neck: { role: "head", rank: 1 },
  thigh: { role: "thigh", rank: 0 },
  leg: { role: "thigh", rank: 1 },
  shin: { role: "shin", rank: 0 },
  calf: { role: "shin", rank: 1 },
  foot: { role: "foot", rank: 0 },
  forearm: { role: "forearm", rank: 0 },
  arm: { role: "upperarm", rank: 1 },
  hand: { role: "hand", rank: 0 },
  wing: { role: "wing", rank: 0 },
  tail: { role: "tail", rank: 0 },
  cloak: { role: "cloak", rank: 0 },
  rag: { role: "rag", rank: 0 },
  dagger: { role: "dagger", rank: 0 },
  bow: { role: "bow", rank: 0 },
  trident: { role: "trident", rank: 0 },
  shadow: { role: "shadow", rank: 0 },
  pad: { role: "shoulderpad", rank: 1 },
};

const JOINT_SIDES = { left: "left", right: "right", l: "left", r: "right" };
const UNKNOWN_JOINT = { role: "unknown", side: null, rank: 0 };

/** Split `Left Wing`, `left_wing` and `LeftWing` into the same tokens. */
export function jointTokens(value) {
  return String(value)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Case, space, underscore and dot insensitive name key. */
export function normalizeJointName(value) {
  return jointTokens(value).join("");
}

function sideOf(tokens) {
  const found = new Set(tokens.map((token) => JOINT_SIDES[token]).filter(Boolean));
  return found.size === 1 ? [...found][0] : null;
}

/** Role, side and rank of one joint, from its id first and its name second. */
export function jointAlias(joint) {
  for (const value of [joint?.id, joint?.name]) {
    if (!text(value)) continue;
    const tokens = jointTokens(value);
    const side = sideOf(tokens);
    for (let index = 0; index + 1 < tokens.length; index += 1) {
      const hit = JOINT_ROLE[tokens[index] + tokens[index + 1]];
      if (hit) return { ...hit, side };
    }
    for (const token of tokens) {
      const hit = JOINT_ROLE[token];
      if (hit) return { ...hit, side };
    }
  }
  return UNKNOWN_JOINT;
}

/**
 * Suggest a source-to-target joint map.
 *
 * Matching runs in three tiers and a target already claimed by an earlier tier
 * is never reassigned: exact joint id, then normalised joint name, then limb
 * role. Two invariants are hard: a sided joint never maps onto another side or
 * onto an unsided joint, and one target joint receives at most one source
 * joint. Anything ambiguous stays unmatched so the caller has to choose.
 *
 * @param {ReadonlyArray<{id: string, name?: string}>} source Source nodes.
 * @param {ReadonlyArray<{id: string, name?: string}>} target Target nodes.
 * @param {{overrides?: Record<string, string>}} [options] Manual choices.
 * @returns {{map: Record<string,string>, unmatched: string[], rejected: object[], conflicts: object[]}}
 */
export function suggestJointMap(source, target, { overrides = {} } = {}) {
  const pending = [...source];
  const targets = [...target];
  const targetIds = new Set(targets.map((joint) => joint.id));
  const targetAlias = new Map(targets.map((joint) => [joint.id, jointAlias(joint)]));
  const sourceAlias = new Map(pending.map((joint) => [joint.id, jointAlias(joint)]));

  const map = {};
  const owner = new Map();
  const conflicts = [];
  const rejected = [];

  for (const joint of pending) {
    const value = overrides[joint.id];
    if (!text(value)) continue;
    if (!targetIds.has(value)) {
      rejected.push({ source: joint.id, target: value, reason: "target-unavailable" });
      continue;
    }
    if (owner.has(value)) {
      conflicts.push({ target: value, sources: [owner.get(value), joint.id] });
      rejected.push({ source: joint.id, target: value, reason: "target-claimed" });
      continue;
    }
    owner.set(value, joint.id);
    map[joint.id] = value;
  }

  const open = () => pending.filter((joint) => map[joint.id] === undefined);
  const free = (id) => !owner.has(id);
  const compatible = (left, right) => left.side === right.side;

  const tiers = [
    { basis: "id", of: (from, to) => from.id === to.id },
    {
      basis: "name",
      of: (from, to) =>
        normalizeJointName(from.name || from.id) === normalizeJointName(to.name || to.id),
    },
    {
      basis: "role",
      of: (from, to) => {
        const role = sourceAlias.get(from.id).role;
        return role !== "unknown" && role === targetAlias.get(to.id).role;
      },
    },
  ];

  for (const tier of tiers) {
    let changed = true;
    while (changed) {
      changed = false;
      const proposers = new Map();
      for (const joint of open()) {
        const alias = sourceAlias.get(joint.id);
        const candidates = targets.filter(
          (candidate) =>
            free(candidate.id) &&
            compatible(alias, targetAlias.get(candidate.id)) &&
            tier.of(joint, candidate),
        );
        if (candidates.length !== 1) continue;
        const id = candidates[0].id;
        proposers.set(id, [...(proposers.get(id) ?? []), joint.id]);
      }
      for (const [id, sources] of proposers) {
        let winners = sources;
        if (sources.length > 1) {
          const rank = targetAlias.get(id).rank;
          const byRank = sources.filter((sourceId) => sourceAlias.get(sourceId).rank === rank);
          if (byRank.length !== 1) {
            conflicts.push({ target: id, sources: [...sources] });
            continue;
          }
          winners = byRank;
        }
        const [sourceId] = winners;
        owner.set(id, sourceId);
        map[sourceId] = id;
        changed = true;
      }
    }
  }

  return { map, unmatched: open().map((joint) => joint.id), rejected, conflicts };
}

/** Whether an entry's clip still needs its source modifier stack baked first. */
export function needsSourceBake(document, clip) {
  const tracks = Array.isArray(clip?.influence_tracks) ? clip.influence_tracks : [];
  const constraints = Array.isArray(document?.constraints) ? document.constraints : [];
  return (
    tracks.some((track) => (track.keys ?? []).some((key) => key.value !== 0)) ||
    constraints.some(
      (constraint) =>
        constraint.enabled === true &&
        constraint.blend !== 0 &&
        !tracks.some((track) => track.constraint === constraint.id),
    )
  );
}

/** Ids present on both sides, which the runtime accepts as identity mappings. */
function commonIds(from, to) {
  const ids = new Set(to);
  return Object.fromEntries(from.filter((id) => ids.has(id)).map((id) => [id, id]));
}

const slotIds = (document) => (document?.slots ?? []).map((slot) => slot.id);
const maskIds = (document) => (document?.masks ?? []).map((mask) => mask.id);
const attachmentIds = (document) =>
  (document?.skins ?? []).flatMap((skin) =>
    (skin.slots ?? []).flatMap((slot) => (slot.attachments ?? []).map((item) => item.id)),
  );

// ---------------------------------------------------------------------------
// Argument validation
// ---------------------------------------------------------------------------

const ACTION_FIELDS = {
  context: [],
  list: ["source", "query", "category", "offset", "limit"],
  read: ["id", "updated_at", "include_document"],
  save: [
    "base_revision",
    "label",
    "clip",
    "category",
    "file_name",
    "id",
    "overwrite",
    "expected_updated_at",
  ],
  apply: [
    "base_revision",
    "id",
    "updated_at",
    "target_clip",
    "node_map",
    "included_nodes",
    "bake_fps",
    "target_stack",
  ],
  remove: ["id", "expected_updated_at"],
};

/**
 * Validate one `animator_motion_library` argument object.
 *
 * @param {unknown} args Tool arguments.
 * @returns {object} Parsed request.
 */
export function parseMotionLibraryArgs(args) {
  if (!isPlainObject(args)) throw new LibraryError("invalid_argument", "arguments must be an object");
  const action = args.action;
  if (typeof action !== "string" || !MOTION_LIBRARY_ACTIONS.includes(action)) {
    throw new LibraryError(
      "invalid_argument",
      `action must be one of ${MOTION_LIBRARY_ACTIONS.join(", ")}`,
    );
  }
  const allowed = ACTION_FIELDS[action];
  for (const key of Object.keys(args)) {
    if (key === "action") continue;
    if (!allowed.includes(key)) {
      throw new LibraryError("invalid_argument", `unknown field ${key} for action ${action}`);
    }
  }
  const request = { action };

  if (action === "list") {
    if (args.source !== undefined) {
      if (args.source !== "saved") {
        throw new LibraryError(
          "invalid_argument",
          "source must be saved; a private session has no bundled catalog",
        );
      }
    }
    if (args.query !== undefined) {
      if (typeof args.query !== "string" || args.query.length > MAX_QUERY_CHARS) {
        throw new LibraryError("invalid_argument", `query must be a string of at most ${MAX_QUERY_CHARS} characters`);
      }
      request.query = args.query;
    }
    if (args.category !== undefined) {
      if (!MOTION_CATEGORIES.includes(args.category)) {
        throw new LibraryError("invalid_argument", `category must be one of ${MOTION_CATEGORIES.join(", ")}`);
      }
      request.category = args.category;
    }
    if (args.offset !== undefined) {
      if (!integer(args.offset)) throw new LibraryError("invalid_argument", "offset must be a non-negative integer");
      request.offset = args.offset;
    }
    if (args.limit !== undefined) {
      if (!integer(args.limit) || args.limit < 1 || args.limit > MAX_LIMIT) {
        throw new LibraryError("invalid_argument", `limit must be an integer in 1..${MAX_LIMIT}`);
      }
      request.limit = args.limit;
    }
    return request;
  }

  if (action === "context") return request;

  if (args.id !== undefined) {
    if (typeof args.id !== "string" || !ENTRY_ID.test(args.id)) {
      throw new LibraryError("invalid_argument", "id must match [a-z0-9][a-z0-9_-]{0,127}");
    }
    request.id = args.id;
  }
  for (const pin of ["updated_at", "expected_updated_at"]) {
    if (args[pin] === undefined) continue;
    if (!integer(args[pin])) throw new LibraryError("invalid_argument", `${pin} must be a non-negative integer`);
    request[pin] = args[pin];
  }

  if (action === "read") {
    if (request.id === undefined) throw new LibraryError("invalid_argument", "read requires id");
    if (args.include_document !== undefined) {
      if (typeof args.include_document !== "boolean") {
        throw new LibraryError("invalid_argument", "include_document must be a boolean");
      }
      request.include_document = args.include_document;
    }
    return request;
  }

  if (action === "remove") {
    if (request.id === undefined) throw new LibraryError("invalid_argument", "remove requires id");
    return request;
  }

  if (!integer(args.base_revision)) {
    throw new LibraryError("invalid_argument", "base_revision must be a non-negative integer");
  }
  request.base_revision = args.base_revision;

  if (action === "save") {
    if (!text(args.label) || args.label.trim().length > MAX_LABEL_CHARS) {
      throw new LibraryError(
        "invalid_argument",
        `label must be a non-empty string of at most ${MAX_LABEL_CHARS} characters`,
      );
    }
    request.label = args.label.trim();
    if (!text(args.clip) || args.clip.length > MAX_CLIP_CHARS) {
      throw new LibraryError(
        "invalid_argument",
        `clip must be a non-empty string of at most ${MAX_CLIP_CHARS} characters`,
      );
    }
    request.clip = args.clip;
    if (args.category !== undefined) {
      if (!MOTION_CATEGORIES.includes(args.category)) {
        throw new LibraryError("invalid_argument", `category must be one of ${MOTION_CATEGORIES.join(", ")}`);
      }
      request.category = args.category;
    }
    if (args.file_name !== undefined) {
      if (!text(args.file_name) || args.file_name.length > MAX_FILE_NAME_CHARS) {
        throw new LibraryError(
          "invalid_argument",
          `file_name must be a non-empty string of at most ${MAX_FILE_NAME_CHARS} characters`,
        );
      }
      if (args.file_name.includes("\0") || args.file_name.includes("/") || args.file_name.includes("\\")) {
        throw new LibraryError("invalid_argument", "file_name is provenance text, not a path");
      }
      request.file_name = args.file_name;
    }
    if (args.id === undefined) {
      request.id = `motion-${randomBytes(6).toString("hex")}`;
      request.generated_id = true;
    }
    if (args.overwrite !== undefined) {
      if (typeof args.overwrite !== "boolean") {
        throw new LibraryError("invalid_argument", "overwrite must be a boolean");
      }
      request.overwrite = args.overwrite;
    }
    return request;
  }

  // apply
  if (request.id === undefined) throw new LibraryError("invalid_argument", "apply requires id");
  if (!text(args.target_clip) || args.target_clip.length > MAX_CLIP_CHARS) {
    throw new LibraryError(
      "invalid_argument",
      `target_clip must be a non-empty string of at most ${MAX_CLIP_CHARS} characters`,
    );
  }
  request.target_clip = args.target_clip;
  if (args.node_map !== undefined) {
    if (!isPlainObject(args.node_map) || Object.keys(args.node_map).length === 0) {
      throw new LibraryError("invalid_argument", "node_map must be a non-empty object");
    }
    for (const [from, to] of Object.entries(args.node_map)) {
      if (!text(from) || !text(to)) {
        throw new LibraryError("invalid_argument", "node_map entries must be non-empty strings");
      }
    }
    request.node_map = { ...args.node_map };
  }
  if (args.included_nodes !== undefined) {
    if (!Array.isArray(args.included_nodes) || args.included_nodes.length > MAX_INCLUDED_NODES) {
      throw new LibraryError(
        "invalid_argument",
        `included_nodes must be an array of at most ${MAX_INCLUDED_NODES} source joint ids`,
      );
    }
    for (const selected of args.included_nodes) {
      if (!text(selected) || selected.length > MAX_CLIP_CHARS) {
        throw new LibraryError(
          "invalid_argument",
          `included_nodes entries must be non-empty joint ids of at most ${MAX_CLIP_CHARS} characters`,
        );
      }
    }
    // An empty selection, an unknown id and a duplicate stay the runtime's own
    // refusals, so a partial transfer reports the same codes as the editor.
    request.included_nodes = [...args.included_nodes];
  }
  if (args.bake_fps !== undefined) {
    if (!integer(args.bake_fps) || args.bake_fps < 1 || args.bake_fps > 120) {
      throw new LibraryError("invalid_argument", "bake_fps must be an integer in 1..120");
    }
    request.bake_fps = args.bake_fps;
  }
  if (args.target_stack !== undefined) {
    if (args.target_stack !== "live" && args.target_stack !== "suppress") {
      throw new LibraryError("invalid_argument", "target_stack must be live or suppress");
    }
    request.target_stack = args.target_stack;
  }
  return request;
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

let scratchFactory = null;

/**
 * Create one scratch store without loading the WebAssembly package until a
 * transfer actually needs it.
 *
 * The import is dynamic on purpose: a bridge session and every non-transfer
 * library call must stay free of the WASM package, and the protocol scratch-copy
 * tests replace the factory module wholesale.
 *
 * @returns {Promise<object>} Unloaded `Animator` handle.
 */
async function createScratch() {
  scratchFactory ??= (await import("./standalone.mjs")).createScratchAnimator;
  return scratchFactory();
}

/** Extract the JSON envelope of one tool result, or `null` when it is not JSON. */
function envelopeOf(result) {
  const item = Array.isArray(result?.content) ? result.content[0] : null;
  if (!isPlainObject(item) || item.type !== "text" || typeof item.text !== "string") return null;
  try {
    const parsed = JSON.parse(item.text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function textResult(body, isError) {
  return { content: [{ type: "text", text: JSON.stringify(body) }], isError: isError === true };
}

/**
 * Compose the standalone motion library tool over one document owner.
 *
 * Bridge mode passes through unchanged: the connected editor keeps owning
 * `animator_library` and its browser-local store. In standalone mode every call
 * goes through the same owner as the document tools, so a save exports the
 * document text at the caller's revision and an apply commits the retargeted
 * clip as one `replace_document` at that same revision.
 *
 * @param {{call: Function, close?: Function}} owner Document owner.
 * @param {{mode?: 'standalone'|'bridge', env?: Record<string, string|undefined>, hooks?: {beforeIndexWrite?: Function}}} [options]
 *   `hooks.beforeIndexWrite` is a test seam: it runs inside the index write,
 *   after the conflict check and before the rename, so a throwing hook exercises
 *   the payload restore path deterministically. Production callers omit it.
 * @returns {{call: Function, close?: Function}}
 */
export function composeMotionLibrary(
  owner,
  { mode = "standalone", env = process.env, hooks = {} } = {},
) {
  if (owner === null || typeof owner !== "object" || typeof owner.call !== "function") {
    throw new TypeError("composeMotionLibrary(owner) requires an owner with { call }");
  }
  if (mode === "bridge") return owner;

  let queue = Promise.resolve();
  function serialize(task) {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function callOwner(name, args) {
    const result = await owner.call(name, args);
    const envelope = envelopeOf(result);
    if (envelope === null) {
      throw new LibraryError("internal_error", `${name} returned no JSON envelope`);
    }
    if (result?.isError === true || envelope.ok !== true) {
      const code = typeof envelope.error?.code === "string" ? envelope.error.code : "internal_error";
      const message =
        typeof envelope.error?.message === "string" ? envelope.error.message : `${name} failed`;
      throw new LibraryError(code, message);
    }
    return envelope;
  }

  /** Read the current document and revision, refusing an unopened session. */
  async function snapshot() {
    const envelope = await callOwner("animator_inspect", { mode: "snapshot" });
    if (!isPlainObject(envelope.document) || !Number.isSafeInteger(envelope.revision)) {
      throw new LibraryError("internal_error", "animator_inspect returned no document");
    }
    return { revision: envelope.revision, document: envelope.document };
  }

  /** The current document revision without reading the whole document. */
  async function currentRevision() {
    const envelope = await callOwner("animator_inspect", { mode: "summary" });
    return Number.isSafeInteger(envelope.revision) ? envelope.revision : 0;
  }

  async function existingEntry(directory, request) {
    if (request.id === undefined) throw new LibraryError("invalid_argument", "id is required");
    const index = await readIndex(directory);
    const entry = index.entries.find((item) => item.id === request.id);
    if (entry === undefined) throw new LibraryError("not_found", `unknown entry ${request.id}`);
    return entry;
  }

  async function actionContext(revision) {
    const directory = await libraryDirectory(env);
    const index = await readIndex(directory);
    let bytes = 0;
    let entries = 0;
    for (const entry of index.entries) {
      const payload = await readJson(path.join(directory, PAYLOAD_DIRECTORY, `${entry.id}.json`));
      if (payload === undefined) continue;
      entries += 1;
      bytes += Buffer.byteLength(JSON.stringify(payload), "utf8");
    }
    return textResult(
      {
        ok: true,
        revision,
        root: { available: true, directory: MOTION_LIBRARY_DIRECTORY },
        entries,
        bytes,
        limits: {
          entries: MAX_ENTRIES,
          snapshot_bytes: MAX_SNAPSHOT_BYTES,
          total_bytes: MAX_TOTAL_BYTES,
          page: MAX_LIMIT,
        },
        actions: [...MOTION_LIBRARY_ACTIONS],
      },
      false,
    );
  }

  async function actionList(request, revision) {
    const directory = await libraryDirectory(env);
    const index = await readIndex(directory);
    const query = (request.query ?? "").trim().toLowerCase();
    const matches = [];
    let skipped = 0;
    for (const entry of byRecency(index.entries)) {
      const haystack = [entry.label, entry.clip_id, entry.id, entry.category];
      if (request.category !== undefined && entry.category !== request.category) continue;
      if (query.length > 0 && !haystack.some((value) => value?.toLowerCase().includes(query))) continue;
      const payload = await readJson(path.join(directory, PAYLOAD_DIRECTORY, `${entry.id}.json`));
      if (payload === undefined) {
        skipped += 1;
        continue;
      }
      matches.push(publicEntry(entry));
    }
    const offset = request.offset ?? 0;
    const limit = request.limit ?? DEFAULT_LIMIT;
    return textResult(
      {
        ok: true,
        revision,
        entries: matches.slice(offset, offset + limit),
        total: matches.length,
        skipped,
      },
      false,
    );
  }

  async function actionRead(request, revision) {
    const directory = await libraryDirectory(env);
    const entry = await existingEntry(directory, request);
    checkPin(entry, request.updated_at);
    const document = await readPayload(directory, entry);
    const body = { ok: true, revision, entry: publicEntry(entry) };
    body.document = request.include_document === true
      ? { format: document.format, file_name: document.file_name, bytes: entry.source_bytes, ron: document.ron }
      : { format: document.format, file_name: document.file_name, bytes: entry.source_bytes };
    return textResult(body, false);
  }

  async function actionSave(request) {
    const directory = await libraryDirectory(env, { create: true });
    const current = await snapshot();
    if (current.revision !== request.base_revision) {
      throw new LibraryError("stale_revision", "the document changed; inspect the current revision", {
        expected: request.base_revision,
        actual: current.revision,
      });
    }
    const clip = (current.document.clips ?? []).find((item) => item.id === request.clip);
    if (clip === undefined) {
      throw new LibraryError("invalid_argument", `unknown clip ${request.clip}`);
    }
    const exported = await callOwner("animator_export", { format: "ron" });
    if (exported.revision !== request.base_revision) {
      throw new LibraryError("stale_revision", "the document changed; inspect the current revision", {
        expected: request.base_revision,
        actual: exported.revision,
      });
    }
    if (typeof exported.document !== "string") {
      throw new LibraryError("internal_error", "animator_export returned no RON text");
    }
    const saved = await saveEntry(
      directory,
      {
        id: request.id,
        label: request.label,
        category: request.category ?? categoryOf(clip.id),
        clip_id: clip.id,
        file_name: request.file_name ?? null,
        ron: exported.document,
        summary: {
          clip_name: typeof clip.name === "string" ? clip.name : null,
          clip_duration_s: typeof clip.duration_s === "number" ? clip.duration_s : null,
          node_count: Array.isArray(current.document.skeleton?.nodes)
            ? current.document.skeleton.nodes.length
            : null,
          clip_count: Array.isArray(current.document.clips) ? current.document.clips.length : null,
        },
      },
      {
        overwrite: request.overwrite === true,
        expected_updated_at: request.expected_updated_at,
        generated_id: request.generated_id === true,
        hooks,
      },
    );
    return textResult(
      {
        ok: true,
        revision: exported.revision,
        entry: saved.entry,
        created: saved.created,
        replaced_id: saved.replaced_id,
        library_revision: saved.revision,
      },
      false,
    );
  }

  async function actionApply(request) {
    const directory = await libraryDirectory(env);
    const entry = await existingEntry(directory, request);
    checkPin(entry, request.updated_at);
    const document = await readPayload(directory, entry);

    const current = await snapshot();
    if (current.revision !== request.base_revision) {
      throw new LibraryError("stale_revision", "the document changed; inspect the current revision", {
        expected: request.base_revision,
        actual: current.revision,
      });
    }
    if ((current.document.clips ?? []).some((clip) => clip.id === request.target_clip)) {
      throw new LibraryError("duplicate_clip", `clip ${request.target_clip} already exists`);
    }

    const scratch = await createScratch();
    try {
      const loaded = JSON.parse(scratch.load_ron(document.ron));
      if (loaded?.ok !== true) {
        throw new LibraryError(
          "source_invalid",
          `the stored snapshot no longer parses: ${loaded?.error?.message ?? "unknown error"}`,
        );
      }
      const source = JSON.parse(scratch.snapshot_json()).document;
      const sourceClip = (source.clips ?? []).find((clip) => clip.id === entry.clip_id);
      if (sourceClip === undefined) {
        throw new LibraryError("not_found", `clip ${entry.clip_id} is missing from the snapshot`);
      }

      const selection =
        request.included_nodes === undefined
          ? null
          : ancestorSelection(source.skeleton?.nodes ?? [], request.included_nodes);
      const overrides = request.node_map ?? {};
      if (selection !== null) {
        const outside = Object.keys(overrides).filter((from) => !selection.has(from));
        if (outside.length > 0) {
          throw new LibraryError(
            "invalid_argument",
            `node_map mentions source joints outside included_nodes: ${outside.join(", ")}`,
            { outside: outside.slice(0, MAX_REPORTED_JOINTS) },
          );
        }
      }
      const suggestion = suggestJointMap(
        source.skeleton?.nodes ?? [],
        current.document.skeleton?.nodes ?? [],
        { overrides },
      );
      for (const entryRejection of suggestion.rejected) {
        const code =
          entryRejection.reason === "target-unavailable" ? "unknown_id" : "invalid_argument";
        throw new LibraryError(
          code,
          `node_map ${entryRejection.source} -> ${entryRejection.target} is ${entryRejection.reason}`,
          { source: entryRejection.source, target: entryRejection.target },
        );
      }
      // Only the selection and its ancestors take part in the transfer map.
      const nodeMap =
        selection === null
          ? suggestion.map
          : Object.fromEntries(
              Object.entries(suggestion.map).filter(([from]) => selection.has(from)),
            );
      const unmatched =
        selection === null
          ? suggestion.unmatched
          : suggestion.unmatched.filter((from) => selection.has(from));
      const claimed = Object.values(nodeMap);
      if (new Set(claimed).size !== claimed.length) {
        throw new LibraryError("invalid_argument", "node_map targets must be distinct");
      }

      let sourceText = document.ron;
      let sourceFormat = "ron";
      if (needsSourceBake(source, sourceClip)) {
        if (request.bake_fps === undefined) {
          throw new LibraryError(
            "retarget_error",
            "the stored clip has active modifiers; pass bake_fps to bake them first",
            { kind: "source_influenced" },
          );
        }
        const baked = JSON.parse(
          scratch.apply_command_json(
            JSON.stringify({
              base_revision: 0,
              command: { type: "bake_modifiers", clip: entry.clip_id, fps: request.bake_fps },
            }),
          ),
        );
        if (baked?.ok !== true) {
          throw new LibraryError(
            "retarget_error",
            `bake_modifiers failed: ${baked?.error?.message ?? "unknown error"}`,
            { kind: baked?.error?.code ?? "bake_failed" },
          );
        }
        sourceText = JSON.parse(scratch.export_json()).document;
        sourceFormat = "json";
      }

      const loadedTarget = JSON.parse(scratch.load_json(JSON.stringify(current.document)));
      if (loadedTarget?.ok !== true) {
        throw new LibraryError(
          "internal_error",
          `the current document did not round-trip: ${loadedTarget?.error?.message ?? "unknown error"}`,
        );
      }
      const retargeted = JSON.parse(
        scratch.retarget_json(
          JSON.stringify({
            source: sourceText,
            source_format: sourceFormat,
            source_clip: entry.clip_id,
            target_clip: request.target_clip,
            node_map: nodeMap,
            translation_scale: { x: 1, y: 1 },
            // A partial transfer moves only transform tracks, so the discrete
            // maps stay empty, exactly like the editor's transfer request.
            slot_map:
              selection === null ? commonIds(slotIds(source), slotIds(current.document)) : {},
            attachment_map:
              selection === null
                ? commonIds(attachmentIds(source), attachmentIds(current.document))
                : {},
            mask_map: commonIds(maskIds(source), maskIds(current.document)),
            ...(selection === null ? {} : { included_nodes: request.included_nodes }),
            ...(request.target_stack !== undefined ? { target_stack: request.target_stack } : {}),
          }),
        ),
      );
      if (retargeted?.ok !== true || !isPlainObject(retargeted.clip)) {
        const error = isPlainObject(retargeted?.error) ? retargeted.error : {};
        throw new LibraryError(
          typeof error.code === "string" ? error.code : "retarget_error",
          typeof error.message === "string" ? error.message : "retarget failed",
          {
            ...(typeof error.kind === "string" ? { kind: error.kind } : {}),
            ...(typeof retargeted?.schema_version === "number"
              ? { schema_version: retargeted.schema_version }
              : {}),
          },
        );
      }
      const schemaVersion = Math.max(
        Number(current.document.schema_version ?? 1),
        Number(retargeted.schema_version ?? 1),
      );
      const applied = await callOwner("animator_apply", {
        base_revision: request.base_revision,
        command: {
          type: "replace_document",
          document: {
            ...current.document,
            schema_version: schemaVersion,
            clips: [...(current.document.clips ?? []), retargeted.clip],
          },
        },
      });
      const clip = retargeted.clip;
      return textResult(
        {
          ok: true,
          revision: applied.revision,
          base_revision: request.base_revision,
          clip_id: clip.id,
          duration_s: clip.duration_s,
          mapped: Object.keys(nodeMap).length,
          unmatched: unmatched.slice(0, MAX_REPORTED_JOINTS),
          conflicts: suggestion.conflicts.slice(0, MAX_REPORTED_JOINTS),
          ...(selection === null
            ? {}
            : { included: request.included_nodes.length, partial: true }),
        },
        false,
      );
    } finally {
      scratch.free();
    }
  }

  async function actionRemove(request, revision) {
    const directory = await libraryDirectory(env);
    // An absent index already answers `not_found`, so the lock is only taken
    // once a stored entry is known to exist.
    const before = await readIndex(directory);
    if (!before.entries.some((item) => item.id === request.id)) {
      throw new LibraryError("not_found", `unknown entry ${request.id}`);
    }
    const removed = await withIndexLock(directory, async () => {
      const index = await readIndex(directory);
      const entry = index.entries.find((item) => item.id === request.id);
      if (entry === undefined) throw new LibraryError("not_found", `unknown entry ${request.id}`);
      checkPin(entry, request.expected_updated_at);
      const next = await writeIndex(
        directory,
        index.entries.filter((item) => item.id !== entry.id),
        index.revision,
        hooks,
      );
      return { entry, libraryRevision: next };
    });
    await unlink(path.join(directory, PAYLOAD_DIRECTORY, `${removed.entry.id}.json`)).catch(() => {});
    return textResult(
      { ok: true, revision, removed: removed.entry.id, library_revision: removed.libraryRevision },
      false,
    );
  }

  async function libraryCall(args) {
    let request;
    try {
      request = parseMotionLibraryArgs(args ?? {});
    } catch (error) {
      if (!(error instanceof LibraryError)) throw error;
      return textResult(
        { ok: false, revision: 0, error: { code: error.code, message: error.message, ...error.details } },
        true,
      );
    }
    let revision = 0;
    try {
      revision = await currentRevision();
    } catch {
      revision = 0;
    }
    try {
      switch (request.action) {
        case "context":
          return await actionContext(revision);
        case "list":
          return await actionList(request, revision);
        case "read":
          return await actionRead(request, revision);
        case "save":
          return await actionSave(request);
        case "apply":
          return await actionApply(request);
        default:
          return await actionRemove(request, revision);
      }
    } catch (error) {
      if (error instanceof LibraryError) {
        return textResult(
          {
            ok: false,
            revision,
            error: { code: error.code, message: error.message, ...error.details },
          },
          true,
        );
      }
      return textResult(
        {
          ok: false,
          revision,
          error: {
            code: "library_error",
            message: error instanceof Error ? error.message.slice(0, 512) : String(error),
          },
        },
        true,
      );
    }
  }

  return {
    async call(name, args) {
      if (name !== MOTION_LIBRARY_TOOL) return serialize(() => owner.call(name, args));
      return serialize(() => libraryCall(args ?? {}));
    },
    ...(typeof owner.close === "function"
      ? { close: (...closeArgs) => owner.close(...closeArgs) }
      : {}),
  };
}
