// Targeted read and targeted patch helpers for the Animator MCP surface.
//
// This module is deliberately isolated: it imports nothing, owns no store, no
// transport and no process state. It is pure document math over the JSON
// document shape produced by `animator.snapshot_json()` (schema v1/v2 as parsed
// by `avengine-animator-schema`).
//
//   selectTargets(document, query?)  -> compact, addressed read of nodes,
//                                       clips, slots, layers and clip events.
//   patchTargets(document, operations) -> a new whole document, or a
//                                       `TargetsError` and no mutation.
//
// The patch result is shaped for exactly one atomic `replace_document` command
// submitted through the existing document store (`animator_apply` with the
// caller's `base_revision`). The input document is never mutated: `patchTargets`
// works on a plain deep clone and only returns it once every operation applied
// and the reference scan introduced no new violation. A rejected patch
// therefore leaves the caller holding the untouched original, which is what
// makes a failed edit roll back without a store-side compensation.
//
// Deliberate limits of this slice:
//   - no arbitrary deep paths; every operation names a `kind`, a stable `id`
//     and a flat field bag whose keys are allow-listed per kind;
//   - ids are stable: a rename is refused, create borrows a new id, and
//     `duplicate` is the only way to add a second clip from an existing one;
//   - masks, skins, poses and constraints are validated as references but are
//     not editable here; an annotation may still name any of the eleven object
//     kinds, because attaching a role or tag does not edit the object itself;
//   - mesh weight inspection is its own bounded page: one mesh attachment is
//     named by `slot`/`attachment`, the vertex range is filtered by an
//     ascending cursor or an explicit index list, and the reply carries the
//     weight and persistent lock flag of every cell of the returned vertices
//     only. It never materialises the whole bone-by-vertex matrix;
//   - prototypes cannot be reached from caller data (`__proto__`,
//     `prototype`, `constructor` are refused everywhere), unknown keys are
//     refused rather than ignored, and missing optional arrays are treated as
//     empty and created on first write.
//
// The whole-document reference scan runs before and after the patch and only
// failures that the patch *introduced* are reported. A document that already
// had a violation keeps loading; a patch cannot add one.

/** Target kinds this module can address by stable id. */
export const TARGET_KINDS = Object.freeze([
  "node",
  "clip",
  "slot",
  "layer",
  "event",
  "clip_mask",
  "attachment",
]);

/**
 * Kind of object a role or tag can be attached to.
 *
 * This mirrors `ObjectKind` in `crates/schema/src/annotation.rs` and is in the
 * same order, which is the canonical `ObjectRef` order the document store
 * writes. It is closed: a new kind is a schema change and must resolve here.
 */
export const OBJECT_KINDS = Object.freeze([
  "node",
  "slot",
  "skin",
  "attachment",
  "layer",
  "mask",
  "constraint",
  "clip",
  "pose",
  "event",
  "texture",
]);

/** `kinds` value that reads the annotation list instead of document objects. */
export const ANNOTATION_KIND = "annotation";

/** Kinds `selectTargets` can return; annotations are read-only here. */
export const SELECT_KINDS = Object.freeze([...TARGET_KINDS, ANNOTATION_KIND]);

/** Accepted spellings for each kind; anything else is `unknown_kind`. */
export const TARGET_KIND_ALIASES = Object.freeze({
  node: "node",
  nodes: "node",
  joint: "node",
  joints: "node",
  bone: "node",
  bones: "node",
  clip: "clip",
  clips: "clip",
  clip_mask: "clip_mask",
  clip_masks: "clip_mask",
  slot: "slot",
  slots: "slot",
  layer: "layer",
  layers: "layer",
  event: "event",
  events: "event",
  attachment: "attachment",
  attachments: "attachment",
  annotation: "annotation",
  annotations: "annotation",
});

/** Default and maximum number of targets `selectTargets` returns. */
export const DEFAULT_TARGET_LIMIT = 64;
export const MAX_TARGET_LIMIT = 512;

/**
 * Query fields that turn `selectTargets` into one bounded mesh weight page.
 *
 * `attachment` alone is a weight read; `slot` alone narrows the attachment target
 * page instead, so a query without `attachment` never asks for weights.
 */
/** Filter fields that narrow the attachment target page by asset or slot. */
export const ATTACHMENT_QUERY_FIELDS = Object.freeze(["asset", "slot"]);
export const MESH_QUERY_FIELDS = Object.freeze(["attachment", "vertices", "cursor"]);

/** Filter fields that narrow the annotation page by one role or tag. */
export const ANNOTATION_QUERY_FIELDS = Object.freeze(["role", "tag"]);

/** Annotation role/tag grammar, mirroring `is_valid_annotation_label` in Rust. */
export const MAX_ANNOTATION_LABEL_BYTES = 64;

/**
 * Upper bound on one target-list page, in serialized target bytes.
 *
 * `limit` bounds the target count, but a name, payload or transform is
 * document-sized, so a page is additionally narrowed until the serialized
 * `targets` array fits this budget. The page still reports `truncated` and a
 * `next_cursor`, so a client reads the same targets in more pages instead of
 * one unbounded reply. One target is never split: a single target larger than
 * the budget is returned alone rather than dropped.
 */
export const MAX_TARGET_PAGE_BYTES = 64 * 1024;

/**
 * Upper bound on weight cells (vertices times influences) in one mesh page.
 *
 * `limit` bounds the vertices, but the influence count comes from the document,
 * so a page is additionally narrowed until `vertices * bones` fits this budget.
 * A narrowed page still reports `truncated` and a `next_cursor`, so a client
 * reads the same vertices in more pages instead of one unbounded reply.
 */
export const MAX_MESH_BONE_CELLS = 8192;

const MAX_ID_LEN = 128;
// Same rule as `is_valid_id` in `crates/schema/src/id.rs`: ASCII only, so the
// character length and the byte length agree.
const ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;

const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

/** Failure raised by both entry points; nothing is ever mutated when thrown. */
export class TargetsError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "TargetsError";
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details = {}) => {
  throw new TargetsError(code, message, details);
};

// --- low-level guards ------------------------------------------------------

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isArray = Array.isArray;

const ownKeys = (value) => Object.keys(value);

function defineKey(target, key, value) {
  // `Object.defineProperty` never invokes a setter, so a document key named
  // `__proto__` can not be turned into a prototype assignment while cloning.
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

const MAX_SCAN_DEPTH = 64;

function assertNoForbiddenKeys(value, path, seen = new Set(), depth = 0) {
  if (value === null || typeof value !== "object") return;
  if (depth > MAX_SCAN_DEPTH) {
    fail("invalid_argument", `${path} is nested deeper than ${MAX_SCAN_DEPTH} levels`, { path });
  }
  if (seen.has(value)) return;
  seen.add(value);
  if (isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      assertNoForbiddenKeys(value[index], `${path}[${index}]`, seen, depth + 1);
    }
    return;
  }
  for (const key of ownKeys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      fail("forbidden_key", `${path}.${key} is refused: prototype keys are not data`, {
        path: `${path}.${key}`,
      });
    }
    assertNoForbiddenKeys(value[key], `${path}.${key}`, seen, depth + 1);
  }
}

function cloneValue(value) {
  if (value === null || typeof value !== "object") return value;
  if (isArray(value)) {
    const copy = new Array(value.length);
    for (let index = 0; index < value.length; index += 1) copy[index] = cloneValue(value[index]);
    return copy;
  }
  const copy = {};
  for (const key of ownKeys(value)) defineKey(copy, key, cloneValue(value[key]));
  return copy;
}

function rejectUnknownKeys(object, allowed, path) {
  for (const key of ownKeys(object)) {
    if (!allowed.includes(key)) {
      fail("unknown_field", `${path}.${key} is not a supported field; allowed: ${allowed.join(", ")}`, {
        path: `${path}.${key}`,
        allowed: [...allowed],
      });
    }
  }
}

function requireObject(value, path) {
  if (!isPlainObject(value)) fail("invalid_argument", `${path} must be an object`, { path });
  assertNoForbiddenKeys(value, path);
  return value;
}

function requireArray(value, path) {
  if (!isArray(value)) fail("invalid_argument", `${path} must be an array`, { path });
  return value;
}

function requireString(value, path) {
  if (typeof value !== "string") fail("invalid_argument", `${path} must be a string`, { path });
  return value;
}

function requireBoolean(value, path) {
  if (typeof value !== "boolean") fail("invalid_argument", `${path} must be a boolean`, { path });
  return value;
}

function requireFiniteNumber(value, path) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail("invalid_argument", `${path} must be a finite number`, { path });
  }
  return value;
}

function requireId(value, path) {
  const id = requireString(value, path);
  if (!ID_PATTERN.test(id) || id.length > MAX_ID_LEN) {
    fail("invalid_id", `${path} "${id}" is not a valid animator id (${ID_PATTERN})`, {
      path,
      id,
    });
  }
  return id;
}

function requireOptionalId(value, path) {
  if (value === null || value === undefined) return null;
  return requireId(value, path);
}

function requireName(value, path, { required = false } = {}) {
  const name = requireString(value, path);
  if (required && name.trim().length === 0) {
    fail("invalid_value", `${path} must not be empty`, { path });
  }
  return name;
}

/** One role or tag: 1..=64 UTF-8 bytes, no edge or control whitespace. */
function requireAnnotationLabel(value, path) {
  const label = requireString(value, path);
  const bytes = utf8ByteLength(label);
  if (
    bytes < 1 ||
    bytes > MAX_ANNOTATION_LABEL_BYTES ||
    label.trim() !== label ||
    /[\u0000-\u001f\u007f-\u009f]/.test(label)
  ) {
    fail(
      "invalid_value",
      `${path} must be 1..=${MAX_ANNOTATION_LABEL_BYTES} UTF-8 bytes with no leading, trailing or control whitespace`,
      { path },
    );
  }
  return label;
}

/** A label list in caller order; a repeated label is refused, not deduplicated. */
function normalizeAnnotationLabels(value, path) {
  const list = requireArray(value, path);
  const seen = new Set();
  const labels = [];
  for (const [index, entry] of list.entries()) {
    const label = requireAnnotationLabel(entry, `${path}[${index}]`);
    if (seen.has(label)) {
      fail("invalid_value", `${path} repeats the label ${JSON.stringify(label)}`, {
        path: `${path}[${index}]`,
        label,
      });
    }
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

function requireVec2(value, path) {
  const object = requireObject(value, path);
  rejectUnknownKeys(object, ["x", "y"], path);
  return {
    x: requireFiniteNumber(object.x, `${path}.x`),
    y: requireFiniteNumber(object.y, `${path}.y`),
  };
}

function requireTransform(value, path) {
  const object = requireObject(value, path);
  rejectUnknownKeys(object, ["translation", "rotation_rad", "scale", "shear"], path);
  const transform = {
    translation: requireVec2(object.translation, `${path}.translation`),
    rotation_rad: requireFiniteNumber(object.rotation_rad, `${path}.rotation_rad`),
    scale: requireVec2(object.scale, `${path}.scale`),
  };
  if (Object.hasOwn(object, "shear")) {
    const shear = requireVec2(object.shear, `${path}.shear`);
    // Zero shear is the identity slant and is stored by omission.
    if (shear.x !== 0 || shear.y !== 0) transform.shear = shear;
  }
  return transform;
}

function requirePayload(value, path) {
  const object = requireObject(value, path);
  const payload = {};
  for (const key of ownKeys(object)) {
    if (key.length === 0) fail("invalid_value", `${path} keys must be non-empty`, { path });
    defineKey(payload, key, requireString(object[key], `${path}[${JSON.stringify(key)}]`));
  }
  return payload;
}

const identityTransform = () => ({
  translation: { x: 0, y: 0 },
  rotation_rad: 0,
  scale: { x: 1, y: 1 },
});

// --- document readers ------------------------------------------------------

function requireDocument(document) {
  if (!isPlainObject(document)) {
    fail("invalid_argument", "document must be a plain object", { path: "document" });
  }
  assertNoForbiddenKeys(document, "document");
  return document;
}

/** Read `path` inside `document`; a missing step yields `undefined`. */
function readPath(document, path) {
  let cursor = document;
  for (const key of path) {
    if (!isPlainObject(cursor) || !Object.hasOwn(cursor, key)) return undefined;
    cursor = cursor[key];
  }
  return cursor;
}

/** Read a collection, treating a missing step or key as an empty list. */
function readCollection(document, path) {
  const value = readPath(document, path);
  if (value === undefined || value === null) return [];
  return isArray(value) ? value : [];
}

/** Read a collection for writing, creating missing containers and arrays. */
function writableCollection(document, path) {
  let cursor = document;
  for (let index = 0; index < path.length; index += 1) {
    const key = path[index];
    const last = index === path.length - 1;
    if (!Object.hasOwn(cursor, key) || cursor[key] === undefined || cursor[key] === null) {
      defineKey(cursor, key, last ? [] : {});
    }
    const next = cursor[key];
    const expected = last ? isArray(next) : isPlainObject(next);
    if (!expected) {
      fail(
        "invalid_value",
        `document.${path.slice(0, index + 1).join(".")} must be ${last ? "an array" : "an object"}`,
        { path: `document.${path.slice(0, index + 1).join(".")}` },
      );
    }
    cursor = next;
  }
  return cursor;
}

const COLLECTIONS = Object.freeze({
  node: ["skeleton", "nodes"],
  clip: ["clips"],
  slot: ["slots"],
  layer: ["layers"],
  clip_mask: ["slot_range_masks"],
});

/** Canonical `ObjectRef` id field per object kind (`texture` stores an asset). */
const OBJECT_ID_FIELDS = Object.freeze({
  node: "node",
  slot: "slot",
  skin: "skin",
  attachment: "attachment",
  layer: "layer",
  mask: "mask",
  constraint: "constraint",
  clip: "clip",
  pose: "pose",
  event: "event",
  texture: "asset",
});

/** Position of each object kind in the canonical `ObjectRef` order. */
const OBJECT_KIND_RANK = new Map(OBJECT_KINDS.map((kind, index) => [kind, index]));

/** UTF-8 byte length without importing a buffer helper. */
function utf8ByteLength(text) {
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0);
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * Flat addressing form shared by select replies and patch operations.
 *
 * The document stores a typed `ObjectRef` such as `{kind:"node",node:"arm"}`;
 * this module addresses the same object as `{kind:"node",id:"arm"}` plus
 * `clip` for an event, because one stable `id` field is far smaller in a
 * `tools/list` schema than eleven typed variants and stays symmetric with the
 * `kind`/`id` pair every other target operation already uses.
 */
function flatTargetOf(value) {
  if (!isPlainObject(value) || !OBJECT_KINDS.includes(value.kind)) return null;
  const kind = value.kind;
  const id = value[OBJECT_ID_FIELDS[kind]];
  if (typeof id !== "string") return null;
  const clip = kind === "event" && typeof value.clip === "string" ? value.clip : null;
  if (kind === "event" && clip === null) return null;
  return { kind, id, clip };
}

function canonicalTarget(target) {
  const ref = { kind: target.kind };
  if (target.kind === "event") {
    ref.clip = target.clip;
    ref.event = target.id;
    return ref;
  }
  ref[OBJECT_ID_FIELDS[target.kind]] = target.id;
  return ref;
}

/** Canonical `ObjectRef` order: kind rank, then owning clip, then id. */
function compareFlatTargets(left, right) {
  const rank = OBJECT_KIND_RANK.get(left.kind) - OBJECT_KIND_RANK.get(right.kind);
  if (rank !== 0) return rank;
  const leftClip = left.clip ?? "";
  const rightClip = right.clip ?? "";
  if (leftClip !== rightClip) return leftClip < rightClip ? -1 : 1;
  return left.id === right.id ? 0 : left.id < right.id ? -1 : 1;
}

function sameFlatTarget(left, right) {
  return left.kind === right.kind && left.id === right.id && left.clip === right.clip;
}

/** Whether one flat reference names an object that still resolves. */
function annotationTargetResolves(document, target) {
  switch (target.kind) {
    case "node":
    case "clip":
    case "slot":
    case "layer":
      return entriesOf(document, target.kind).some((entry) => entry.id === target.id);
    case "event":
      return eventEntriesOf(document, target.clip).some(({ event }) => event.id === target.id);
    case "attachment":
      for (const ids of attachmentsBySlot(document).values()) {
        if (ids.includes(target.id)) return true;
      }
      return false;
    case "texture": {
      const textures = readPath(document, ["textures"]);
      return isPlainObject(textures) && Object.hasOwn(textures, target.id);
    }
    default:
      return readCollection(document, [target.kind === "skin" ? "skins" : `${target.kind}s`]).some(
        (entry) => isPlainObject(entry) && entry.id === target.id,
      );
  }
}

/** Read-only roles or tags of one stored annotation, ignoring foreign entries. */
function labelsOf(value) {
  return isArray(value) ? value.filter((label) => typeof label === "string") : [];
}

/**
 * Every stored annotation in canonical order, narrowed by one role or tag.
 *
 * A stored `ObjectRef` is converted to the flat addressing form so a reader can
 * hand it straight back to an annotation patch operation.
 */
function annotationEntries(document, role, tag) {
  const entries = [];
  for (const raw of readCollection(document, ["annotations"])) {
    if (!isPlainObject(raw)) continue;
    const target = flatTargetOf(raw.target);
    if (target === null) continue;
    const roles = labelsOf(raw.roles);
    const tags = labelsOf(raw.tags);
    if (role !== null && !roles.includes(role)) continue;
    if (tag !== null && !tags.includes(tag)) continue;
    entries.push({ id: target.id, target, roles, tags });
  }
  return entries.sort((left, right) => compareFlatTargets(left.target, right.target));
}

/**
 * Replace one object's annotation in canonical `ObjectRef` order.
 *
 * An empty pair of lists removes the entry, because an annotation without a
 * role or tag carries no information. Roles and tags keep the caller's order.
 */
function setObjectAnnotation(document, target, roles, tags) {
  const list = writableCollection(document, ["annotations"]);
  const matches = (entry) => {
    const existing = isPlainObject(entry) ? flatTargetOf(entry.target) : null;
    return existing !== null && sameFlatTarget(existing, target);
  };
  const index = list.findIndex(matches);
  if (roles.length === 0 && tags.length === 0) {
    if (index >= 0) list.splice(index, 1);
    return false;
  }
  if (index >= 0) list.splice(index, 1);
  const entry = { target: canonicalTarget(target) };
  if (roles.length > 0) entry.roles = roles;
  if (tags.length > 0) entry.tags = tags;
  let at = list.length;
  for (let cursor = 0; cursor < list.length; cursor += 1) {
    const other = isPlainObject(list[cursor]) ? flatTargetOf(list[cursor].target) : null;
    if (other !== null && compareFlatTargets(other, target) > 0) {
      at = cursor;
      break;
    }
  }
  list.splice(at, 0, entry);
  return true;
}

/** Drop the annotation of one object, returning whether one was present. */
function removeObjectAnnotation(document, target) {
  const list = readCollection(document, ["annotations"]);
  for (let index = 0; index < list.length; index += 1) {
    const entry = list[index];
    const existing = isPlainObject(entry) ? flatTargetOf(entry.target) : null;
    if (existing !== null && sameFlatTarget(existing, target)) {
      list.splice(index, 1);
      return true;
    }
  }
  return false;
}

/**
 * Remove annotations whose object this patch deleted or replaced away.
 *
 * `replace_document` rejects a dangling annotation, so a patch that deletes an
 * annotated object would otherwise fail instead of finishing the edit the
 * caller asked for. Dropping the entry in the same patch keeps the document
 * valid and mirrors the store, where deleting an object drops its annotation
 * in the same revision. It never creates the `annotations` key, so a legacy
 * document keeps its exact shape.
 */
function dropDanglingAnnotations(document) {
  const list = readPath(document, ["annotations"]);
  if (!isArray(list)) return 0;
  let dropped = 0;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const entry = list[index];
    const target = isPlainObject(entry) ? flatTargetOf(entry.target) : null;
    if (target === null || !annotationTargetResolves(document, target)) {
      list.splice(index, 1);
      dropped += 1;
    }
  }
  if (list.length === 0) delete document.annotations;
  return dropped;
}

/** All entries of `kind`, skipping non-object entries (reported by the scan). */
function entriesOf(document, kind) {
  if (kind === "event") return [];
  if (kind === "attachment") {
    // Attachments are nested in a skin's slot groups, not a top-level list,
    // so every row carries the slot and skin that own it.
    const entries = [];
    for (const skin of readCollection(document, ["skins"])) {
      if (!isPlainObject(skin)) continue;
      const skinId = typeof skin.id === "string" ? skin.id : "";
      for (const group of isArray(skin.slots) ? skin.slots : []) {
        if (!isPlainObject(group) || typeof group.slot !== "string") continue;
        for (const attachment of isArray(group.attachments) ? group.attachments : []) {
          if (!isPlainObject(attachment) || typeof attachment.id !== "string") continue;
          entries.push({ ...attachment, slot: group.slot, skin: skinId });
        }
      }
    }
    return entries;
  }
  const list = readCollection(document, COLLECTIONS[kind]);
  return list.filter((entry) => isPlainObject(entry));
}

/** Find one entry by stable id; duplicates are an ambiguity, not a guess. */
function findUniqueEntry(list, id, kind, path) {
  const matches = list.filter((entry) => isPlainObject(entry) && entry.id === id);
  if (matches.length === 0) {
    fail("not_found", `${kind} "${id}" does not exist`, { kind, id, path });
  }
  if (matches.length > 1) {
    fail("ambiguous_id", `${kind} id "${id}" appears ${matches.length} times in ${path}`, {
      kind,
      id,
      path,
      matches: matches.length,
    });
  }
  return matches[0];
}

function eventEntriesOf(document, clipId) {
  const clips = readCollection(document, COLLECTIONS.clip);
  const clip = clips.find((entry) => isPlainObject(entry) && entry.id === clipId);
  if (!clip) return [];
  const events = isArray(clip.events) ? clip.events : [];
  return events
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => isPlainObject(event));
}

function attachmentsBySlot(document) {
  const map = new Map();
  const skins = readCollection(document, ["skins"]);
  for (const skin of skins) {
    if (!isPlainObject(skin) || !isArray(skin.slots)) continue;
    for (const group of skin.slots) {
      if (!isPlainObject(group)) continue;
      const list = isArray(group.attachments) ? group.attachments : [];
      const ids = map.get(group.slot) ?? [];
      for (const attachment of list) {
        if (isPlainObject(attachment) && typeof attachment.id === "string") ids.push(attachment.id);
      }
      map.set(group.slot, ids);
    }
  }
  return map;
}

/**
 * Resolve the one mesh attachment a mesh weight page addresses.
 *
 * `attachment` names an attachment id document-wide; `slot`, when given, must
 * be the slot group that owns it. An attachment that exists but is not a mesh
 * or linked mesh, a slot that does not own it, and a duplicate occurrence are
 * separate refusals rather than a silent first match.
 *
 * A `linked_mesh` carries no geometry of its own: vertices, UVs, triangle
 * indices, bone influences and weight locks live on its concrete `source`
 * attachment, so this resolver follows exactly one hop and reports that
 * canonical attachment. The link's own id, name, pivot, asset and region stay
 * untouched; only the weight-bearing payload comes from the source.
 */
function meshAttachmentOf(document, meshQuery) {
  const groups = [];
  for (const skin of readCollection(document, ["skins"])) {
    if (!isPlainObject(skin) || !isArray(skin.slots)) continue;
    for (const group of skin.slots) {
      if (!isPlainObject(group) || !isArray(group.attachments)) continue;
      for (const attachment of group.attachments) {
        if (isPlainObject(attachment) && attachment.id === meshQuery.attachment) {
          groups.push({ slot: typeof group.slot === "string" ? group.slot : null, attachment });
        }
      }
    }
  }
  if (groups.length === 0) {
    fail("not_found", `attachment "${meshQuery.attachment}" does not exist`, {
      kind: "attachment",
      id: meshQuery.attachment,
    });
  }
  const meshes = groups.filter(
    ({ attachment }) =>
      isPlainObject(attachment.kind) &&
      (attachment.kind.kind === "mesh" || attachment.kind.kind === "linked_mesh"),
  );
  if (meshes.length === 0) {
    fail(
      "invalid_value",
      `attachment "${meshQuery.attachment}" is not a mesh attachment; only meshes and linked meshes carry weights and locks`,
      { kind: "attachment", id: meshQuery.attachment },
    );
  }
  const scoped =
    meshQuery.slot === null ? meshes : meshes.filter((group) => group.slot === meshQuery.slot);
  if (scoped.length === 0) {
    fail(
      "not_found",
      `slot "${meshQuery.slot}" does not own attachment "${meshQuery.attachment}"`,
      { kind: "attachment", id: meshQuery.attachment, slot: meshQuery.slot },
    );
  }
  if (scoped.length > 1) {
    fail(
      "ambiguous_id",
      `attachment "${meshQuery.attachment}" appears ${scoped.length} times in slot "${scoped[0].slot}"; narrow the query`,
      { kind: "attachment", id: meshQuery.attachment, slot: scoped[0].slot, matches: scoped.length },
    );
  }
  const target = scoped[0];
  if (target.attachment.kind.kind === "mesh") {
    return { slot: target.slot, attachment: target.attachment, source: null, kind: target.attachment.kind };
  }
  return linkedMeshSource(document, target);
}

/**
 * Follow one link to the concrete mesh that owns its weights and locks.
 *
 * The source is another attachment id in the same document. Links to links are
 * rejected by the schema, so this lookup never recurses: a source that is itself
 * a `linked_mesh`, a source that does not exist and a source in another slot are
 * separate refusals that name the offending id instead of leaking a page of
 * zeroed weights.
 */
function linkedMeshSource(document, target) {
  const link = target.attachment.kind;
  const sourceId = typeof link.source === "string" ? link.source : null;
  if (sourceId === null) {
    fail(
      "invalid_value",
      `linked mesh attachment "${target.attachment.id}" has no source attachment id`,
      { kind: "attachment", id: target.attachment.id },
    );
  }
  const matches = [];
  for (const skin of readCollection(document, ["skins"])) {
    if (!isPlainObject(skin) || !isArray(skin.slots)) continue;
    for (const group of skin.slots) {
      if (!isPlainObject(group) || !isArray(group.attachments)) continue;
      for (const attachment of group.attachments) {
        if (isPlainObject(attachment) && attachment.id === sourceId) {
          matches.push({ slot: typeof group.slot === "string" ? group.slot : null, attachment });
        }
      }
    }
  }
  if (matches.length !== 1) {
    fail(
      "dangling_reference",
      matches.length === 0
        ? `linked mesh attachment "${target.attachment.id}" points at missing source "${sourceId}"`
        : `linked mesh attachment "${target.attachment.id}" points at ambiguous source "${sourceId}"`,
      {
        kind: "attachment",
        id: sourceId,
        attachment: target.attachment.id,
        matches: matches.length,
      },
    );
  }
  const source = matches[0];
  if (!isPlainObject(source.attachment.kind) || source.attachment.kind.kind !== "mesh") {
    fail(
      "dangling_reference",
      `linked mesh attachment "${target.attachment.id}" points at "${sourceId}", which is not a concrete mesh`,
      { kind: "attachment", id: sourceId, attachment: target.attachment.id },
    );
  }
  if (source.slot !== target.slot) {
    fail(
      "dangling_reference",
      `linked mesh attachment "${target.attachment.id}" in slot "${target.slot}" points at "${sourceId}" in slot "${source.slot}"`,
      {
        kind: "attachment",
        id: sourceId,
        attachment: target.attachment.id,
        slot: target.slot,
        source_slot: source.slot,
      },
    );
  }
  return {
    slot: target.slot,
    attachment: target.attachment,
    source: source.attachment.id,
    kind: source.attachment.kind,
  };
}

/**
 * One bounded page of mesh weights and persistent lock flags.
 *
 * Only the returned vertices are expanded into cells; the vertex count, the
 * bone count and the locked cell count are read from the array lengths and the
 * lock list, never from a materialised matrix. Candidate order is ascending
 * vertex index, so `next_cursor` is the exclusive lower bound of the next page
 * and paging stays deterministic across calls and processes. A page is also
 * narrowed to `MAX_MESH_BONE_CELLS` weight cells, so `limit: 512` over a mesh
 * with many influences returns several pages instead of one large reply.
 *
 * A `linked_mesh` reports the same page from its canonical source and names
 * that source, so the link identity in `attachment` and the weight owner in
 * `source` are never confused.
 */
function meshWeightSelection(document, normalized) {
  const { slot, attachment, source, kind } = meshAttachmentOf(document, normalized.mesh);
  const vertexCount = isArray(kind.vertices) ? kind.vertices.length : 0;
  const rawInfluences = isArray(kind.bone_influences)
    ? kind.bone_influences
    : isArray(kind.influences)
      ? kind.influences
      : [];
  const bones = [];
  for (const row of rawInfluences) {
    if (!isPlainObject(row) || typeof row.bone !== "string") continue;
    bones.push({ bone: row.bone, weights: isArray(row.weights) ? row.weights : [] });
  }
  const rawLocks = isArray(kind.bone_weight_locks)
    ? kind.bone_weight_locks
    : isArray(kind.weight_locks)
      ? kind.weight_locks
      : [];
  const lockedByBone = new Map();
  let lockedCellCount = 0;
  for (const lock of rawLocks) {
    if (!isPlainObject(lock) || typeof lock.bone !== "string") continue;
    const indices = isArray(lock.vertices) ? lock.vertices : [];
    let set = lockedByBone.get(lock.bone);
    if (set === undefined) {
      set = new Set();
      lockedByBone.set(lock.bone, set);
    }
    for (const index of indices) {
      if (!Number.isInteger(index) || index < 0) continue;
      lockedCellCount += 1;
      set.add(index);
    }
  }

  if (normalized.mesh.vertices !== null) {
    for (const index of normalized.mesh.vertices) {
      if (index >= vertexCount) {
        fail(
          "invalid_value",
          `query.vertices includes vertex ${index} but the mesh has ${vertexCount} vertices`,
          { path: "query.vertices", vertex: index, vertex_count: vertexCount },
        );
      }
    }
  }

  const cursor = normalized.mesh.cursor;
  // `limit` bounds the vertices; the influence count is the document's, so the
  // page is narrowed until the whole cell matrix fits the response budget.
  const cellsPerVertex = bones.length;
  const pageSize =
    cellsPerVertex > 0
      ? Math.min(normalized.limit, Math.max(1, Math.floor(MAX_MESH_BONE_CELLS / cellsPerVertex)))
      : normalized.limit;
  const limit = pageSize;
  let pageIndices;
  let nextCursor;
  let truncated;
  if (normalized.mesh.vertices !== null) {
    const candidates = normalized.mesh.vertices.filter((index) => index >= cursor);
    pageIndices = candidates.slice(0, limit);
    truncated = candidates.length > pageIndices.length;
    nextCursor = truncated ? pageIndices[pageIndices.length - 1] + 1 : null;
  } else {
    const start = Math.min(cursor, vertexCount);
    const end = Math.min(vertexCount, start + limit);
    pageIndices = [];
    for (let index = start; index < end; index += 1) pageIndices.push(index);
    truncated = end < vertexCount;
    nextCursor = truncated ? end : null;
  }

  const vertices = pageIndices.map((index) => ({
    index,
    weights: bones.map((bone) => {
      const value = bone.weights[index];
      return {
        bone: bone.bone,
        weight: typeof value === "number" ? value : null,
        locked: lockedByBone.get(bone.bone)?.has(index) === true,
      };
    }),
  }));

  return {
    mesh: {
      slot: slot ?? null,
      attachment: attachment.id,
      linked: source !== null,
      source,
      vertex_count: vertexCount,
      bone_count: bones.length,
      locked_cell_count: lockedCellCount,
      vertices,
      next_cursor: nextCursor,
    },
    truncated,
  };
}

function countsOf(document) {
  const counts = {};
  for (const kind of ["node", "clip", "slot", "layer"]) {
    counts[kind] = readCollection(document, COLLECTIONS[kind]).length;
  }
  counts.event = readCollection(document, COLLECTIONS.clip).reduce(
    (total, clip) => total + (isPlainObject(clip) && isArray(clip.events) ? clip.events.length : 0),
    0,
  );
  return counts;
}

// --- selectTargets ---------------------------------------------------------

function normalizeKind(value, path, allowed = TARGET_KINDS) {
  const text = requireString(value, path);
  const kind = TARGET_KIND_ALIASES[text];
  if (!kind || !allowed.includes(kind)) {
    fail("unknown_kind", `${path} "${text}" is not one of ${allowed.join(", ")}`, {
      path,
      kind: text,
    });
  }
  return kind;
}

function requireVertexIndex(value, path) {
  const number = requireFiniteNumber(value, path);
  if (!Number.isInteger(number) || number < 0) {
    fail("invalid_value", `${path} must be a non-negative integer vertex index`, { path });
  }
  return number;
}

const CURSOR_VERSION = 1;

/**
 * An opaque, deterministic continuation token for a target-list page.
 *
 * It names the last target returned (kind and stable id) plus the revision the
 * page was read at, so the next page resumes after that identity without an
 * offset that could shift, and a changed store is reported as `stale_cursor`
 * instead of silently repeating or skipping targets.
 */
function encodeTargetCursor(kind, id, revision) {
  const payload = [CURSOR_VERSION, Number.isSafeInteger(revision) ? revision : null, kind, id];
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeTargetCursor(value, path) {
  if (typeof value !== "string" || value.length === 0 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    fail("invalid_cursor", `${path} is not a target cursor`, { path });
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    fail("invalid_cursor", `${path} is not a target cursor`, { path });
  }
  const version = isArray(parsed) && parsed.length === 4 ? parsed[0] : null;
  const revision = isArray(parsed) ? parsed[1] : null;
  const kind = isArray(parsed) ? parsed[2] : null;
  const id = isArray(parsed) ? parsed[3] : null;
  if (
    version !== CURSOR_VERSION ||
    (revision !== null && !Number.isSafeInteger(revision)) ||
    typeof kind !== "string" ||
    !SELECT_KINDS.includes(kind) ||
    typeof id !== "string" ||
    id.length > MAX_ID_LEN ||
    !ID_PATTERN.test(id)
  ) {
    fail("invalid_cursor", `${path} is not a target cursor`, { path });
  }
  return { id, kind, revision };
}

/** Ascending, deduplicated vertex filter of at most one page worth of indices. */
function normalizeVertexFilter(value) {
  const list = requireArray(value, "query.vertices");
  if (list.length === 0) {
    fail("invalid_value", "query.vertices must not be empty", { path: "query.vertices" });
  }
  if (list.length > MAX_TARGET_LIMIT) {
    fail("invalid_value", `query.vertices accepts at most ${MAX_TARGET_LIMIT} indices`, {
      path: "query.vertices",
      max: MAX_TARGET_LIMIT,
    });
  }
  const seen = new Set();
  const indices = [];
  for (const [index, entry] of list.entries()) {
    const vertex = requireVertexIndex(entry, `query.vertices[${index}]`);
    if (seen.has(vertex)) {
      fail("invalid_value", `query.vertices repeats vertex ${vertex}`, {
        path: `query.vertices[${index}]`,
        vertex,
      });
    }
    seen.add(vertex);
    indices.push(vertex);
  }
  return indices.sort((left, right) => left - right);
}

function normalizeQuery(query) {
  const object = requireObject(query ?? {}, "query");
  rejectUnknownKeys(
    object,
    [
      "kinds",
      "ids",
      "clip",
      "limit",
      ...ANNOTATION_QUERY_FIELDS,
      ...MESH_QUERY_FIELDS,
      ...ATTACHMENT_QUERY_FIELDS,
    ],
    "query",
  );
  const normalized = {
    kinds: null,
    ids: null,
    clip: null,
    role: null,
    tag: null,
    asset: null,
    attachment_slot: null,
    limit: DEFAULT_TARGET_LIMIT,
    cursor: null,
    mesh: null,
  };
  if (Object.hasOwn(object, "kinds")) {
    const list = requireArray(object.kinds, "query.kinds");
    if (list.length === 0) fail("invalid_argument", "query.kinds must not be empty", { path: "query.kinds" });
    const kinds = [];
    for (const [index, value] of list.entries()) {
      const kind = normalizeKind(value, `query.kinds[${index}]`, SELECT_KINDS);
      if (!kinds.includes(kind)) kinds.push(kind);
    }
    normalized.kinds = kinds;
  }
  if (Object.hasOwn(object, "ids")) {
    const list = requireArray(object.ids, "query.ids");
    const ids = [];
    for (const [index, value] of list.entries()) {
      const id = requireString(value, `query.ids[${index}]`);
      if (!ids.includes(id)) ids.push(id);
    }
    normalized.ids = ids;
  }
  if (Object.hasOwn(object, "clip")) normalized.clip = requireId(object.clip, "query.clip");
  if (Object.hasOwn(object, "limit")) {
    const limit = requireFiniteNumber(object.limit, "query.limit");
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_TARGET_LIMIT) {
      fail("invalid_value", `query.limit must be an integer within 1..=${MAX_TARGET_LIMIT}`, {
        path: "query.limit",
      });
    }
    normalized.limit = limit;
  }
  for (const field of ANNOTATION_QUERY_FIELDS) {
    if (Object.hasOwn(object, field)) {
      normalized[field] = requireAnnotationLabel(object[field], `query.${field}`);
    }
  }
  if (Object.hasOwn(object, "asset")) normalized.asset = requireId(object.asset, "query.asset");
  // `slot` narrows the attachment page unless `attachment` asks for weights,
  // so one field name never means two filters at once.
  if (Object.hasOwn(object, "slot") && !Object.hasOwn(object, "attachment")) {
    normalized.attachment_slot = requireId(object.slot, "query.slot");
  }
  const meshFields = ["attachment", "vertices", "cursor"].filter(
    (key) => Object.hasOwn(object, key) && !(key === "cursor" && typeof object.cursor === "string"),
  );
  if (typeof object.cursor === "string") {
    for (const key of ["attachment", "vertices"]) {
      if (Object.hasOwn(object, key)) {
        fail(
          "invalid_argument",
          `query.${key} can not be combined with a target-list cursor`,
          { path: `query.${key}` },
        );
      }
    }
    normalized.cursor = decodeTargetCursor(object.cursor, "query.cursor");
  }
  if (meshFields.length > 0) {
    for (const key of ["kinds", "ids", "clip", ...ANNOTATION_QUERY_FIELDS]) {
      if (Object.hasOwn(object, key)) {
        fail(
          "invalid_argument",
          `query.${key} can not be combined with mesh weight fields (${meshFields.join(", ")})`,
          { path: `query.${key}` },
        );
      }
    }
    if (!Object.hasOwn(object, "attachment")) {
      fail("invalid_argument", "query.attachment is required to read mesh weights", {
        path: "query.attachment",
      });
    }
    normalized.mesh = {
      attachment: requireId(object.attachment, "query.attachment"),
      slot: Object.hasOwn(object, "slot") ? requireId(object.slot, "query.slot") : null,
      vertices: Object.hasOwn(object, "vertices") ? normalizeVertexFilter(object.vertices) : null,
      cursor: Object.hasOwn(object, "cursor") ? requireVertexIndex(object.cursor, "query.cursor") : 0,
    };
    normalized.kinds = [];
    return normalized;
  }
  const kinds = normalized.kinds ?? ["node", "clip", "slot", "layer"];
  const annotationFilters = ANNOTATION_QUERY_FIELDS.filter((key) => normalized[key] !== null);
  if (annotationFilters.length > 0 && !kinds.includes("annotation")) {
    fail(
      "invalid_argument",
      `query.${annotationFilters[0]} is only meaningful when kind annotation is requested`,
      { path: `query.${annotationFilters[0]}` },
    );
  }
  if (normalized.clip !== null && !kinds.includes("event")) {
    fail("invalid_argument", "query.clip is only meaningful when kind event is requested", {
      path: "query.clip",
    });
  }
  if (kinds.includes("event") && normalized.clip === null) {
    fail("invalid_argument", "query.clip is required to select clip events", {
      path: "query.clip",
    });
  }
  const attachmentFilters = ["asset", "attachment_slot"].filter(
    (key) => normalized[key] !== null,
  );
  if (attachmentFilters.length > 0 && !kinds.includes("attachment")) {
    const field = attachmentFilters[0] === "asset" ? "asset" : "slot";
    fail(
      "invalid_argument",
      `query.${field} is only meaningful when kind attachment is requested`,
      { path: `query.${field}` },
    );
  }
  normalized.kinds = kinds;
  return normalized;
}

/**
 * Authored rest points and wrap flag of one path constraint.
 *
 * The points come in start, control and end order, the order a path
 * deformation track indexes them, and a weighted path reads each point's rest
 * position so a bound point and a free one are reported alike. A constraint
 * that places no chain along a path reports `null`.
 *
 * @param {object} constraint Parsed constraint entry.
 * @returns {{points: Array<{x: number, y: number}>, closed: boolean}|null}
 */
function pathConstraintPoints(constraint) {
  if (!isPlainObject(constraint) || !isPlainObject(constraint.kind)) return null;
  const kind = constraint.kind;
  if (kind.kind !== "bone_path" && kind.kind !== "weighted_path") return null;
  const path = kind.path;
  if (!isPlainObject(path) || !isArray(path.segments)) return null;
  const weighted = kind.kind === "weighted_path";
  const pointOf = (value) => {
    const point = weighted && isPlainObject(value) ? value.point : value;
    if (!isPlainObject(point)) return null;
    if (typeof point.x !== "number" || typeof point.y !== "number") return null;
    return { x: point.x, y: point.y };
  };
  const points = [pointOf(path.start)];
  for (const segment of path.segments) {
    if (!isPlainObject(segment)) return null;
    if (segment.kind === "line") {
      points.push(pointOf(segment.to));
    } else if (segment.kind === "cubic") {
      points.push(pointOf(segment.control1), pointOf(segment.control2), pointOf(segment.to));
    } else {
      return null;
    }
  }
  if (points.some((point) => point === null)) return null;
  return { points, closed: path.closed === true };
}

/**
 * Compact read of one clip path track: key times and the sparse deformation.
 *
 * A track reports its placement key times per channel and, for a deformation
 * track, the bound point count and the keyed sparse offsets. Values stay out
 * of the page because the caller reads a whole document only when it needs
 * them, so an authored track costs one short row per key here.
 *
 * @param {object} track Parsed path track entry.
 */
function pathTrackSummary(track) {
  const times = (keys) => (isArray(keys) ? keys : [])
    .filter((key) => isPlainObject(key) && typeof key.time_s === "number")
    .map((key) => key.time_s);
  const deform = isPlainObject(track.deform) ? track.deform : null;
  const topology = deform !== null && isPlainObject(deform.topology) ? deform.topology : null;
  const summary = {
    constraint: track.constraint,
    start_key_times: times(track.start),
    spacing_key_times: times(track.spacing),
    deform: null,
  };
  if (deform === null) return summary;
  summary.deform = {
    point_count: topology !== null && isArray(topology.points) ? topology.points.length : 0,
    closed: topology !== null && topology.closed === true,
    keys: (isArray(deform.keys) ? deform.keys : [])
      .filter(isPlainObject)
      .map((key) => ({
        time_s: key.time_s,
        offsets: (isArray(key.offsets) ? key.offsets : [])
          .filter(isPlainObject)
          .map((entry) => ({ point: entry.point, offset: entry.offset })),
      })),
  };
  return summary;
}

/**
 * Compact read of one animated mask track: one short row per key.
 *
 * Activation is stepped and offsets stay sparse (empty reuses the static
 * polygon), so the row carries the authored values the caller cannot derive
 * from the polygon alone.
 *
 * @param {object} track Parsed mask clip track.
 */
function clipMaskTrackSummary(track) {
  return {
    clip: track.clip,
    keys: (isArray(track.keys) ? track.keys : [])
      .filter(isPlainObject)
      .map((key) => ({
        time_s: key.time_s,
        active: key.active !== false,
        offsets: (isArray(key.offsets) ? key.offsets : [])
          .filter(isPlainObject)
          .map((offset) => ({ x: offset.x, y: offset.y })),
      })),
  };
}

function targetEntry(kind, entry, extra) {
  switch (kind) {
    case "node":
      return {
        kind,
        id: entry.id,
        name: typeof entry.name === "string" ? entry.name : "",
        parent: entry.parent ?? null,
        length: entry.length ?? null,
        // The schema omits a flag while it is true, so a legacy node reads
        // back as full inheritance instead of an absent setting.
        inherit_rotation: entry.inherit_rotation !== false,
        inherit_scale: entry.inherit_scale !== false,
        rest: entry.rest,
        local: entry.local,
      };
    case "clip":
      return {
        kind,
        id: entry.id,
        name: typeof entry.name === "string" ? entry.name : "",
        duration_s: entry.duration_s,
        looping: entry.looping === true,
        mask: entry.mask ?? null,
        transform_track_count: isArray(entry.transform_tracks) ? entry.transform_tracks.length : 0,
        attachment_track_count: isArray(entry.attachment_tracks) ? entry.attachment_tracks.length : 0,
        draw_order_track_count: isArray(entry.draw_order_tracks) ? entry.draw_order_tracks.length : 0,
        influence_track_count: isArray(entry.influence_tracks) ? entry.influence_tracks.length : 0,
        color_track_count: isArray(entry.color_tracks) ? entry.color_tracks.length : 0,
        // A tint track may key the light or dark end, so the dark count is
        // reported separately instead of merged into one ambiguous number.
        dark_color_track_count: (isArray(entry.color_tracks) ? entry.color_tracks : []).filter(
          (track) => isPlainObject(track) && track.layer === "Dark",
        ).length,
        path_track_count: isArray(entry.path_tracks) ? entry.path_tracks.length : 0,
        // Path tracks are the only track kind a compact clip row expands,
        // because a deformation key names authored points the caller cannot
        // derive from a count alone.
        path_tracks: (isArray(entry.path_tracks) ? entry.path_tracks : [])
          .filter(isPlainObject)
          .map(pathTrackSummary),
        event_count: isArray(entry.events) ? entry.events.length : 0,
      };
    case "slot":
      return {
        kind,
        id: entry.id,
        name: typeof entry.name === "string" ? entry.name : "",
        bone: entry.bone,
        layer: entry.layer,
        default_attachment: entry.default_attachment ?? null,
        draw_order: entry.draw_order,
        blend_mode: typeof entry.blend_mode === "string" ? entry.blend_mode : "normal",
        tint: entry.tint ?? null,
        // The dark end of the two-color tint, or null when the slot keeps the
        // legacy single-tint behavior. Authored white is a real dark end.
        dark_tint: entry.dark_tint ?? null,
        attachments: extra?.attachments ?? [],
      };
    case "attachment": {
      const record = isPlainObject(entry.kind) ? entry.kind : null;
      const pivot = isPlainObject(entry.pivot) ? entry.pivot : null;
      const size = record !== null && isPlainObject(record.size) ? record.size : null;
      return {
        kind,
        id: entry.id,
        name: typeof entry.name === "string" ? entry.name : "",
        slot: extra?.slot ?? null,
        skin: extra?.skin ?? null,
        // `type` is the attachment kind (image, mesh, rect...), so a caller can
        // tell a region-bearing image from one whose artwork comes from UVs.
        type: record === null ? null : (record.kind ?? null),
        asset: record === null ? null : (record.asset ?? null),
        region: record !== null && isArray(record.region) ? [...record.region] : null,
        size: size === null ? null : { x: size.x, y: size.y },
        pivot:
          pivot === null
            ? null
            : {
                offset: {
                  x: isPlainObject(pivot.offset) ? pivot.offset.x : 0,
                  y: isPlainObject(pivot.offset) ? pivot.offset.y : 0,
                },
                rotation_rad: typeof pivot.rotation_rad === "number" ? pivot.rotation_rad : 0,
              },
        // The quad the attachment draws, in rig units around its pivot, so a
        // reader sees placement without re-deriving the rotation.
        quad: attachmentQuad(size, pivot),
      };
    }
    case "layer":
      return {
        kind,
        id: entry.id,
        name: typeof entry.name === "string" ? entry.name : "",
        visible: entry.visible === true,
        locked: entry.locked === true,
        mask: entry.mask ?? null,
        slot_count: extra?.slot_count ?? 0,
      };
    case "clip_mask":
      return {
        kind,
        id: entry.id,
        name: typeof entry.name === "string" ? entry.name : "",
        bone: entry.bone ?? null,
        polygon: (isArray(entry.polygon) ? entry.polygon : [])
          .filter(isPlainObject)
          .map((point) => ({ x: point.x, y: point.y })),
        range: isPlainObject(entry.range) ? entry.range : { first: null, last: null },
        invert: entry.invert === true,
        clip_tracks: (isArray(entry.clip_tracks) ? entry.clip_tracks : [])
          .filter(isPlainObject)
          .map(clipMaskTrackSummary),
      };
    case "event":
      return {
        kind,
        id: entry.id,
        clip: extra.clip,
        index: extra.index,
        time_s: entry.time_s,
        payload: isPlainObject(entry.payload) ? entry.payload : {},
      };
    case "annotation":
      return {
        kind,
        id: entry.id,
        target: entry.target,
        roles: entry.roles,
        tags: entry.tags,
      };
    default:
      return fail("unknown_kind", `unknown target kind "${kind}"`, { kind });
  }
}

/** Four world-space corners of the quad an attachment draws, or null. */
function attachmentQuad(size, pivot) {
  if (size === null || pivot === null) return null;
  const halfX = size.x / 2;
  const halfY = size.y / 2;
  const rotation = typeof pivot.rotation_rad === "number" ? pivot.rotation_rad : 0;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const offsetX = isPlainObject(pivot.offset) ? pivot.offset.x : 0;
  const offsetY = isPlainObject(pivot.offset) ? pivot.offset.y : 0;
  return [
    [-halfX, -halfY],
    [halfX, -halfY],
    [halfX, halfY],
    [-halfX, halfY],
  ].map(([x, y]) => ({
    x: offsetX + x * cos - y * sin,
    y: offsetY + x * sin + y * cos,
  }));
}

function collectKind(document, kind, query, attachments) {
  if (kind === "annotation") {
    return annotationEntries(document, query.role, query.tag).map((entry) =>
      targetEntry("annotation", entry),
    );
  }
  if (kind === "event") {
    const clips = entriesOf(document, "clip");
    if (!clips.some((clip) => clip.id === query.clip)) {
      fail("not_found", `clip "${query.clip}" does not exist`, { kind: "clip", id: query.clip });
    }
    return eventEntriesOf(document, query.clip)
      .map(({ event, index }) =>
        targetEntry("event", event, { clip: query.clip, index }),
      )
      .sort((left, right) => left.index - right.index);
  }
  if (kind === "attachment") {
    return entriesOf(document, "attachment")
      .filter((entry) => query.asset === null || entry.kind?.asset === query.asset)
      .filter((entry) => query.attachment_slot === null || entry.slot === query.attachment_slot)
      .map((entry) => targetEntry("attachment", entry, { slot: entry.slot, skin: entry.skin }));
  }
  const entries = entriesOf(document, kind);
  if (kind === "slot") {
    return entries.map((entry) =>
      targetEntry("slot", entry, { attachments: attachments.get(entry.id) ?? [] }),
    );
  }
  if (kind === "layer") {
    const slots = entriesOf(document, "slot");
    return entries.map((entry) =>
      targetEntry("layer", entry, {
        slot_count: slots.filter((slot) => slot.layer === entry.id).length,
      }),
    );
  }
  return entries.map((entry) => targetEntry(kind, entry));
}

/**
 * Compact addressed read.
 *
 * `query` is `{kinds?, ids?, clip?, role?, tag?, limit?, cursor?}`. Without
 * `ids` the requested kinds are returned in document order; with `ids` each id
 * must resolve to exactly one target, and an id that exists in more than one
 * kind is `ambiguous_id` instead of being guessed. `role` and `tag` narrow the
 * annotation kind before the page is cut, so a filtered traversal resumes from
 * the same filtered order.
 *
 * A target-list page returns `next_cursor` when more targets remain. The cursor
 * is an opaque string naming the last returned target and the revision it was
 * read at: passing it back continues after that identity, a cursor for another
 * kind or a malformed token is `invalid_cursor`, and a cursor whose target or
 * revision no longer matches the document is `stale_cursor`. Pass the same
 * `base_revision` to every page for a stable traversal. A page is narrowed to
 * `MAX_TARGET_PAGE_BYTES` serialized target bytes as well as `limit` targets.
 *
 * A query that names `slot`, `attachment`, `vertices` or an integer `cursor` is
 * a mesh weight page instead: `attachment` is required, `slot` narrows it to
 * the owning slot group, `vertices` filters to explicit ascending indices,
 * `cursor` is the inclusive lower bound of a continuation page, and `limit`
 * bounds the number of vertices. The reply is `{kinds: [], counts: {},
 * returned, truncated, targets: [], mesh}` where `mesh` carries the vertex
 * rows, each cell's weight and persistent lock flag, `linked`/`source` for a
 * linked mesh and `next_cursor` for the next page.
 *
 * @param {object} document Parsed document.
 * @param {object} [query] Target or mesh page query.
 * @param {{revision?: number|null}} [options] Revision the document was read at.
 */
export function selectTargets(document, query, options = {}) {
  const doc = requireDocument(document);
  const revision = Number.isSafeInteger(options?.revision) ? options.revision : null;
  const normalized = normalizeQuery(query);
  if (normalized.mesh !== null) {
    const page = meshWeightSelection(doc, normalized);
    return {
      ok: true,
      kinds: [],
      counts: {},
      returned: page.mesh.vertices.length,
      truncated: page.truncated,
      targets: [],
      mesh: page.mesh,
    };
  }
  const attachments = normalized.kinds.includes("slot") ? attachmentsBySlot(doc) : new Map();

  const grouped = new Map();
  for (const kind of normalized.kinds) grouped.set(kind, collectKind(doc, kind, normalized, attachments));

  const counted = {};
  for (const kind of normalized.kinds) counted[kind] = grouped.get(kind).length;

  let targets;
  if (normalized.ids !== null) {
    targets = [];
    for (const id of normalized.ids) {
      const matches = [];
      for (const kind of normalized.kinds) {
        for (const target of grouped.get(kind)) {
          if (target.id === id) matches.push(target);
        }
      }
      if (matches.length === 0) {
        fail("not_found", `no ${normalized.kinds.join("/")} target has id "${id}"`, {
          id,
          kinds: normalized.kinds,
        });
      }
      if (matches.length > 1) {
        fail(
          "ambiguous_id",
          `id "${id}" exists in ${matches.length} targets (${matches.map((m) => m.kind).join(", ")}); narrow query.kinds`,
          { id, kinds: matches.map((match) => match.kind) },
        );
      }
      targets.push(matches[0]);
    }
  } else {
    targets = normalized.kinds.flatMap((kind) => grouped.get(kind));
  }

  let start = 0;
  if (normalized.cursor !== null) {
    const cursor = normalized.cursor;
    if (!normalized.kinds.includes(cursor.kind)) {
      fail(
        "invalid_cursor",
        `query.cursor names kind ${cursor.kind}, which is not in query.kinds`,
        { path: "query.cursor", kind: cursor.kind },
      );
    }
    if (cursor.revision !== null && revision !== null && cursor.revision !== revision) {
      fail("stale_cursor", `query.cursor was read at revision ${cursor.revision}, not ${revision}`, {
        path: "query.cursor",
        expected: revision,
        actual: cursor.revision,
      });
    }
    const index = targets.findIndex(
      (target) => target.kind === cursor.kind && target.id === cursor.id,
    );
    if (index < 0) {
      fail(
        "stale_cursor",
        `query.cursor target ${cursor.kind} ${cursor.id} is no longer present; restart the traversal`,
        { path: "query.cursor", kind: cursor.kind, id: cursor.id },
      );
    }
    start = index + 1;
  }

  const page = [];
  let pageBytes = 2; // the serialized "[]" around the target list
  for (let index = start; index < targets.length; index += 1) {
    if (page.length >= normalized.limit) break;
    const target = targets[index];
    const size = Buffer.byteLength(JSON.stringify(target), "utf8") + (page.length === 0 ? 0 : 1);
    if (page.length > 0 && pageBytes + size > MAX_TARGET_PAGE_BYTES) break;
    page.push(target);
    pageBytes += size;
  }

  const truncated = start + page.length < targets.length;
  const nextCursor =
    truncated && page.length > 0
      ? encodeTargetCursor(page[page.length - 1].kind, page[page.length - 1].id, revision)
      : null;

  return {
    ok: true,
    kinds: [...normalized.kinds],
    counts: counted,
    returned: page.length,
    truncated,
    next_cursor: nextCursor,
    targets: page,
  };
}

// --- patchTargets ----------------------------------------------------------

const CREATE_FIELDS = Object.freeze({
  node: ["id", "name", "parent", "rest", "local", "length", "inherit_rotation", "inherit_scale"],
  clip: ["id", "name", "duration_s", "looping", "mask"],
  slot: [
    "id",
    "name",
    "bone",
    "layer",
    "default_attachment",
    "draw_order",
    "blend_mode",
    "tint",
    "dark_tint",
  ],
  layer: ["id", "name", "visible", "locked", "mask"],
  event: ["id", "time_s", "payload"],
  clip_mask: ["id", "name", "bone", "polygon", "first", "last", "invert"],
  // An image attachment is created from the same fields the record and the
  // placement command carry, so separate PNGs and packed regions share one
  // create path.
  attachment: ["slot", "id", "name", "asset", "region", "pivot", "size"],
});

const UPDATE_FIELDS = Object.freeze({
  node: ["name", "parent", "rest", "local", "length", "inherit_rotation", "inherit_scale"],
  clip: ["name", "duration_s", "looping", "mask"],
  slot: [
    "name",
    "bone",
    "layer",
    "default_attachment",
    "draw_order",
    "blend_mode",
    "tint",
    "dark_tint",
  ],
  layer: ["name", "visible", "locked", "mask"],
  event: ["time_s", "payload"],
  clip_mask: ["name", "bone", "polygon", "first", "last", "invert"],
  // A pivot, region or size edit keeps the artwork where it is; `slot` moves
  // the record unchanged to another slot of its owning skin.
  attachment: ["name", "region", "pivot", "size", "slot"],
});

/// Slot source-compositing modes in schema order. `normal` is the documented
/// default and is stored by omission, so authoring it clears the field.
const BLEND_MODES = Object.freeze(["normal", "additive", "multiply", "screen"]);

const OP_FIELDS = Object.freeze({
  create: ["op", "kind", "clip", "value"],
  update: ["op", "kind", "clip", "id", "fields"],
  delete: ["op", "kind", "clip", "id"],
  duplicate: ["op", "kind", "id", "newId", "name"],
  // One ordered list of every slot id; the first becomes the lowest draw order.
  set_slot_order: ["op", "order"],
});

/**
 * Operation fields for the two annotation edits.
 *
 * They address one object through the flat `target` form rather than through
 * `kind`/`id`, because an annotation can name any of the eleven object kinds,
 * including the six that are not otherwise editable here.
 */
const ANNOTATION_OP_FIELDS = Object.freeze({
  set_annotation: ["op", "target", "roles", "tags"],
  remove_annotation: ["op", "target"],
});
const BUILD_SKELETON_OP_FIELDS = Object.freeze(["op", "anchors", "links"]);
const MAX_SKELETON_ANCHORS = 256;

const I32_MIN = -2147483648;
const I32_MAX = 2147483647;

function normalizeOperation(value, index) {
  const object = requireObject(value, `operations[${index}]`);
  const op = requireString(object.op, `operations[${index}].op`);
  const isAnnotation = Object.hasOwn(ANNOTATION_OP_FIELDS, op);
  const isBuild = op === "build_skeleton";
  const isSlotOrder = op === "set_slot_order";
  if (!isAnnotation && !isBuild && !isSlotOrder && !Object.hasOwn(OP_FIELDS, op)) {
    fail(
      "unsupported_operation",
      `operations[${index}].op "${op}" is not one of ${[...ownKeys(OP_FIELDS), ...ownKeys(ANNOTATION_OP_FIELDS), "build_skeleton"].join(", ")}`,
      { path: `operations[${index}].op`, op },
    );
  }
  const path = `operations[${index}]`;
  rejectUnknownKeys(
    object,
    isAnnotation ? ANNOTATION_OP_FIELDS[op] : isBuild ? BUILD_SKELETON_OP_FIELDS : OP_FIELDS[op],
    path,
  );
  if (isBuild) {
    for (const key of ["anchors", "links"]) {
      if (!Object.hasOwn(object, key)) {
        fail("invalid_argument", `${path}.${key} is required`, { path: `${path}.${key}` });
      }
    }
    return { op, kind: null, clip: null, object, path };
  }
  if (isSlotOrder) {
    if (!Object.hasOwn(object, "order")) {
      fail("invalid_argument", `${path}.order is required`, { path: `${path}.order` });
    }
    return { op, kind: null, clip: null, object, path };
  }
  if (isAnnotation) {
    if (!Object.hasOwn(object, "target")) {
      fail("invalid_argument", `${path}.target is required`, { path: `${path}.target` });
    }
    return {
      op,
      kind: null,
      clip: null,
      object,
      path,
      target: normalizeAnnotationTarget(object.target, `${path}.target`),
    };
  }
  if (!Object.hasOwn(object, "kind")) {
    fail("invalid_argument", `operations[${index}].kind is required`, {
      path: `operations[${index}].kind`,
    });
  }
  const kind = normalizeKind(object.kind, `operations[${index}].kind`);
  const clip = Object.hasOwn(object, "clip") ? requireId(object.clip, `${path}.clip`) : null;
  if (kind === "event" && clip === null && op !== "duplicate") {
    fail("invalid_argument", `${path}.clip is required for event operations`, { path: `${path}.clip` });
  }
  if (kind !== "event" && clip !== null) {
    fail("unknown_field", `${path}.clip is only valid for kind "event"`, { path: `${path}.clip` });
  }
  if (op === "duplicate" && kind !== "clip") {
    fail("unsupported_operation", `${path}: duplicate supports kind "clip" only`, {
      path,
      kind,
    });
  }
  return { op, kind, clip, object, path };
}

function assertKindEditable(kind) {
  if (!TARGET_KINDS.includes(kind)) {
    fail("unsupported_operation", `kind "${kind}" is not editable in this slice`, { kind });
  }
}

/** Shape of one flat annotation target; resolution happens against the patch. */
function normalizeAnnotationTarget(value, path) {
  const object = requireObject(value, path);
  rejectUnknownKeys(object, ["kind", "id", "clip"], path);
  const kind = requireString(object.kind, `${path}.kind`);
  if (!OBJECT_KINDS.includes(kind)) {
    fail("unknown_kind", `${path}.kind "${kind}" is not one of ${OBJECT_KINDS.join(", ")}`, {
      path: `${path}.kind`,
      kind,
    });
  }
  const id = requireId(object.id, `${path}.id`);
  let clip = null;
  if (kind === "event") {
    if (!Object.hasOwn(object, "clip")) {
      fail("invalid_argument", `${path}.clip is required for an event target`, {
        path: `${path}.clip`,
      });
    }
    clip = requireId(object.clip, `${path}.clip`);
  } else if (Object.hasOwn(object, "clip")) {
    fail("unknown_field", `${path}.clip is only valid for kind "event"`, {
      path: `${path}.clip`,
    });
  }
  return { kind, id, clip };
}

// --- skeleton construction from explicit anchors and links ---------------
//
// A skeleton annotation is an explicit list of rest-space anchor coordinates
// and parent/child links. No image recognition or attachment geometry is
// consulted: every position comes from the caller, and the annotation compiles
// to ordinary `create` node operations that run through the same atomic
// `replace_document` path as every other patch operation.
const IDENTITY_AFFINE = Object.freeze({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
const numberOr = (value, fallback) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
/** Convert one T*R*Sh*S transform to a 2D affine matrix [[a,c,e],[b,d,f]]. */
function transformAffine(transform) {
  if (!isPlainObject(transform)) return IDENTITY_AFFINE;
  const translation = isPlainObject(transform.translation) ? transform.translation : {};
  const scale = isPlainObject(transform.scale) ? transform.scale : {};
  const shear = isPlainObject(transform.shear) ? transform.shear : {};
  const rotation = numberOr(transform.rotation_rad, 0);
  const sx = numberOr(scale.x, 1);
  const sy = numberOr(scale.y, 1);
  const shx = numberOr(shear.x, 0);
  const shy = numberOr(shear.y, 0);
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return {
    a: (cos - sin * shy) * sx,
    b: (sin + cos * shy) * sx,
    c: (cos * shx - sin) * sy,
    d: (sin * shx + cos) * sy,
    e: numberOr(translation.x, 0),
    f: numberOr(translation.y, 0),
  };
}
function composeAffine(parent, local) {
  return {
    a: parent.a * local.a + parent.c * local.b,
    b: parent.b * local.a + parent.d * local.b,
    c: parent.a * local.c + parent.c * local.d,
    d: parent.b * local.c + parent.d * local.d,
    e: parent.a * local.e + parent.c * local.f + parent.e,
    f: parent.b * local.e + parent.d * local.f + parent.f,
  };
}
function existingRestWorlds(document) {
  const byId = new Map();
  for (const node of entriesOf(document, "node")) {
    if (typeof node.id === "string") byId.set(node.id, node);
  }
  const cache = new Map();
  const visiting = new Set();
  const worldOf = (id) => {
    if (cache.has(id)) return cache.get(id);
    const node = byId.get(id);
    if (!node) return IDENTITY_AFFINE;
    if (visiting.has(id)) return IDENTITY_AFFINE;
    visiting.add(id);
    const parent = typeof node.parent === "string" ? worldOf(node.parent) : IDENTITY_AFFINE;
    const world = composeAffine(parent, transformAffine(node.rest));
    visiting.delete(id);
    cache.set(id, world);
    return world;
  };
  for (const id of byId.keys()) worldOf(id);
  return cache;
}
const copyTransform = (transform) => {
  const copy = {
    translation: { x: transform.translation.x, y: transform.translation.y },
    rotation_rad: transform.rotation_rad,
    scale: { x: transform.scale.x, y: transform.scale.y },
  };
  if (transform.shear) copy.shear = { x: transform.shear.x, y: transform.shear.y };
  return copy;
};
/**
 * Compile one explicit anchor/link annotation into ordinary node `create`
 * operations.
 *
 * Anchors name new nodes at document-space rest coordinates; links name their
 * parent, either another anchor or an existing skeleton node. Every new node
 * keeps the parent's rest linear part (rotation 0, scale 1 locally), sits
 * exactly on its anchor coordinate, and takes the link distance as `length`
 * when positive. Parents are emitted before children and siblings keep their
 * anchor order. The whole annotation is validated before any operation is
 * returned; a cycle, duplicate link, unknown endpoint, duplicate id or extra
 * skeleton root throws `TargetsError` and produces nothing.
 */
export function compileSkeletonAnnotations(document, annotation, path = "build_skeleton") {
  const object = requireObject(annotation, path);
  rejectUnknownKeys(object, ["anchors", "links"], path);
  const rawAnchors = requireArray(object.anchors, `${path}.anchors`);
  const rawLinks = requireArray(object.links, `${path}.links`);
  if (rawAnchors.length < 1 || rawAnchors.length > MAX_SKELETON_ANCHORS) {
    fail("invalid_value", `${path}.anchors must contain 1..=${MAX_SKELETON_ANCHORS} anchors`, {
      path: `${path}.anchors`,
      min: 1,
      max: MAX_SKELETON_ANCHORS,
    });
  }
  if (rawLinks.length > MAX_SKELETON_ANCHORS) {
    fail("invalid_value", `${path}.links accepts at most ${MAX_SKELETON_ANCHORS} links`, {
      path: `${path}.links`,
      max: MAX_SKELETON_ANCHORS,
    });
  }
  const existing = entriesOf(document, "node");
  const existingIds = new Set(
    existing.filter((node) => typeof node.id === "string").map((node) => node.id),
  );
  const anchors = new Map();
  for (const [index, entry] of rawAnchors.entries()) {
    const at = `${path}.anchors[${index}]`;
    const raw = requireObject(entry, at);
    rejectUnknownKeys(raw, ["id", "x", "y"], at);
    const id = requireId(raw.id, `${at}.id`);
    if (existingIds.has(id) || anchors.has(id)) {
      fail("duplicate_id", `${at}.id "${id}" already names a skeleton node`, { path: `${at}.id`, id });
    }
    anchors.set(id, {
      id,
      x: requireFiniteNumber(raw.x, `${at}.x`),
      y: requireFiniteNumber(raw.y, `${at}.y`),
    });
  }
  const parentOf = new Map();
  for (const [index, entry] of rawLinks.entries()) {
    const at = `${path}.links[${index}]`;
    const raw = requireObject(entry, at);
    rejectUnknownKeys(raw, ["parent", "child"], at);
    const parent = requireId(raw.parent, `${at}.parent`);
    const child = requireId(raw.child, `${at}.child`);
    if (!anchors.has(child)) {
      if (existingIds.has(child)) {
        fail("invalid_argument", `${at}.child must name a new anchor, not existing node "${child}"`, {
          path: `${at}.child`,
          id: child,
        });
      }
      fail("dangling_reference", `${at}.child references unknown anchor "${child}"`, {
        path: `${at}.child`,
        id: child,
      });
    }
    if (!anchors.has(parent) && !existingIds.has(parent)) {
      fail("dangling_reference", `${at}.parent references unknown anchor or node "${parent}"`, {
        path: `${at}.parent`,
        id: parent,
      });
    }
    if (parent === child) {
      fail("invalid_value", `${at} links anchor "${child}" to itself`, { path: at, id: child });
    }
    if (parentOf.has(child)) {
      fail("invalid_value", `${at} gives anchor "${child}" a second parent link`, {
        path: `${at}.child`,
        id: child,
      });
    }
    parentOf.set(child, parent);
  }
  for (const id of anchors.keys()) {
    const seen = new Set([id]);
    let cursor = parentOf.get(id);
    while (cursor !== undefined && anchors.has(cursor)) {
      if (seen.has(cursor)) {
        fail("invalid_value", `${path}.links contains a cycle at anchor "${id}"`, {
          path: `${path}.links`,
          id,
        });
      }
      seen.add(cursor);
      cursor = parentOf.get(cursor);
    }
  }
  const existingRoots = existing.filter((node) => node.parent === null || node.parent === undefined).length;
  const newRoots = [...anchors.keys()].filter((id) => !parentOf.has(id)).length;
  const totalRoots = existingRoots + newRoots;
  if (totalRoots !== 1) {
    fail(
      "invalid_value",
      totalRoots > 1
        ? `${path} would leave ${totalRoots} skeleton roots; link every anchor into the existing skeleton`
        : `${path} would leave no skeleton root`,
      { path, roots: totalRoots },
    );
  }
  const worlds = existingRestWorlds(document);
  const linearCache = new Map();
  const linearOfAnchor = (id) => {
    if (linearCache.has(id)) return linearCache.get(id);
    const parent = parentOf.get(id);
    let linear;
    if (parent === undefined) {
      linear = { a: 1, b: 0, c: 0, d: 1 };
    } else if (anchors.has(parent)) {
      linear = linearOfAnchor(parent);
    } else {
      const world = worlds.get(parent) ?? IDENTITY_AFFINE;
      linear = { a: world.a, b: world.b, c: world.c, d: world.d };
    }
    linearCache.set(id, linear);
    return linear;
  };
  const compiled = [];
  const emitted = new Set();
  const emit = (id) => {
    if (emitted.has(id)) return;
    const parent = parentOf.get(id);
    if (parent !== undefined && anchors.has(parent)) emit(parent);
    const anchor = anchors.get(id);
    let rest;
    let length = null;
    if (parent === undefined) {
      rest = {
        translation: { x: anchor.x, y: anchor.y },
        rotation_rad: 0,
        scale: { x: 1, y: 1 },
      };
    } else {
      let origin;
      let linear;
      if (anchors.has(parent)) {
        const parentAnchor = anchors.get(parent);
        origin = { x: parentAnchor.x, y: parentAnchor.y };
        linear = linearOfAnchor(parent);
      } else {
        const world = worlds.get(parent) ?? IDENTITY_AFFINE;
        origin = { x: world.e, y: world.f };
        linear = { a: world.a, b: world.b, c: world.c, d: world.d };
      }
      const det = linear.a * linear.d - linear.b * linear.c;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
        fail("invalid_value", `${path} parent "${parent}" has a singular rest transform`, {
          path: `${path}.links`,
          id: parent,
        });
      }
      const dx = anchor.x - origin.x;
      const dy = anchor.y - origin.y;
      const distance = Math.hypot(dx, dy);
      length = distance > 0 ? distance : null;
      rest = {
        translation: {
          x: (linear.d * dx - linear.c * dy) / det,
          y: (-linear.b * dx + linear.a * dy) / det,
        },
        rotation_rad: 0,
        scale: { x: 1, y: 1 },
      };
    }
    compiled.push({
      op: "create",
      kind: "node",
      value: {
        id,
        name: id,
        parent: parent ?? null,
        rest,
        local: copyTransform(rest),
        length,
      },
    });
    emitted.add(id);
  };
  for (const id of anchors.keys()) emit(id);
  return compiled;
}
function currentLayerOfSlot(document, slot) {
  const layers = entriesOf(document, "layer");
  return layers.find((layer) => layer.id === slot.layer) ?? null;
}

function assertLayerUnlocked(document, layerId, action, path) {
  const layer = entriesOf(document, "layer").find((entry) => entry.id === layerId);
  if (layer && layer.locked === true) {
    fail("layer_locked", `layer "${layerId}" is locked; ${action} is refused`, {
      path,
      layer: layerId,
    });
  }
}

/** Ids already used by `kind`; used both for create and duplicate checks. */
function usedIds(document, kind) {
  return new Set(entriesOf(document, kind).map((entry) => entry.id));
}

function assertUnusedId(document, kind, id, path, code) {
  if (usedIds(document, kind).has(id)) {
    fail(code, `${kind} id "${id}" is already used`, { path, kind, id });
  }
}

function assertNodeExists(document, nodeId, path) {
  const nodes = entriesOf(document, "node");
  if (!nodes.some((node) => node.id === nodeId)) {
    fail("dangling_reference", `${path} references unknown node "${nodeId}"`, {
      path,
      kind: "node",
      id: nodeId,
    });
  }
}

function assertSlotExists(document, slotId, path) {
  const slots = entriesOf(document, "slot");
  if (!slots.some((slot) => slot.id === slotId)) {
    fail("dangling_reference", `${path} references unknown slot "${slotId}"`, {
      path,
      kind: "slot",
      id: slotId,
    });
  }
}

/** A mask outline: at least three finite points in rig units. */
function requirePolygon(value, path) {
  const list = requireArray(value, path);
  if (list.length < 3) {
    fail("invalid_value", `${path} needs at least three points`, { path, points: list.length });
  }
  return list.map((point, index) => requireVec2(point, `${path}[${index}]`));
}

/**
 * Resolve one inclusive, non-reversed slot range by document order.
 *
 * `first` and `last` name existing slots and `first` must not follow `last` in
 * the `slots` array, which is the order the runtime clips drawables in.
 */
function resolveSlotRange(document, first, last, path) {
  assertSlotExists(document, first, `${path}.first`);
  assertSlotExists(document, last, `${path}.last`);
  const slots = entriesOf(document, "slot");
  const firstIndex = slots.findIndex((slot) => slot.id === first);
  const lastIndex = slots.findIndex((slot) => slot.id === last);
  if (firstIndex > lastIndex) {
    fail("invalid_value", `${path} range.first must not follow range.last in slot order`, {
      path,
    });
  }
  return { first, last };
}

function assertLayerExists(document, layerId, path) {
  const layers = entriesOf(document, "layer");
  if (!layers.some((layer) => layer.id === layerId)) {
    fail("dangling_reference", `${path} references unknown layer "${layerId}"`, {
      path,
      kind: "layer",
      id: layerId,
    });
  }
}

function assertMaskExists(document, maskId, path) {
  const masks = readCollection(document, ["masks"]);
  if (!masks.some((mask) => isPlainObject(mask) && mask.id === maskId)) {
    fail("dangling_reference", `${path} references unknown mask "${maskId}"`, {
      path,
      kind: "mask",
      id: maskId,
    });
  }
}

function assertAttachmentOfSlot(document, slot, attachmentId, path) {
  const owned = attachmentsBySlot(document).get(slot.id) ?? [];
  if (!owned.includes(attachmentId)) {
    fail(
      "dangling_reference",
      `${path} references attachment "${attachmentId}" which slot "${slot.id}" does not own in any skin`,
      { path, kind: "attachment", id: attachmentId, slot: slot.id },
    );
  }
}

/// True when `candidateParent` is `nodeId` itself or one of its descendants, so
/// reparenting onto it would close a cycle.
function wouldCycle(document, nodeId, candidateParent) {
  const byId = new Map(entriesOf(document, "node").map((node) => [node.id, node]));
  const guard = new Set();
  let cursor = candidateParent;
  while (cursor !== null && cursor !== undefined && !guard.has(cursor)) {
    if (cursor === nodeId) return true;
    guard.add(cursor);
    cursor = byId.get(cursor)?.parent ?? null;
  }
  return false;
}

/// Write one inheritance flag in its canonical document form.
///
/// The schema defaults both flags to true and omits them while true, so an
/// enabling patch removes the key and a legacy node keeps its byte-compatible
/// shape; only a disabled flag is stored.
function setInheritanceFlag(node, field, value, path) {
  if (requireBoolean(value, path)) {
    delete node[field];
  } else {
    node[field] = false;
  }
}

function createNode(document, value, path) {
  const fields = requireObject(value, `${path}.value`);
  rejectUnknownKeys(fields, CREATE_FIELDS.node, `${path}.value`);
  const id = requireId(fields.id, `${path}.value.id`);
  assertUnusedId(document, "node", id, `${path}.value.id`, "duplicate_id");
  const node = { id, name: "", parent: null, rest: identityTransform(), local: identityTransform(), length: null };
  if (Object.hasOwn(fields, "name")) node.name = requireName(fields.name, `${path}.value.name`);
  if (Object.hasOwn(fields, "parent")) {
    node.parent = requireOptionalId(fields.parent, `${path}.value.parent`);
    if (node.parent !== null) assertNodeExists(document, node.parent, `${path}.value.parent`);
  }
  if (Object.hasOwn(fields, "rest")) node.rest = requireTransform(fields.rest, `${path}.value.rest`);
  if (Object.hasOwn(fields, "local")) node.local = requireTransform(fields.local, `${path}.value.local`);
  if (Object.hasOwn(fields, "length")) {
    node.length =
      fields.length === null ? null : requireFiniteNumber(fields.length, `${path}.value.length`);
  }
  for (const field of ["inherit_rotation", "inherit_scale"]) {
    if (Object.hasOwn(fields, field)) {
      setInheritanceFlag(node, field, fields[field], `${path}.value.${field}`);
    }
  }
  const nodes = writableCollection(document, COLLECTIONS.node);
  nodes.push(node);
  return node;
}

function updateNode(document, id, value, path) {
  const fields = requireObject(value, `${path}.fields`);
  rejectUnknownKeys(fields, UPDATE_FIELDS.node, `${path}.fields`);
  const nodes = writableCollection(document, COLLECTIONS.node);
  const node = findUniqueEntry(nodes, id, "node", "document.skeleton.nodes");
  if (Object.hasOwn(fields, "name")) node.name = requireName(fields.name, `${path}.fields.name`);
  if (Object.hasOwn(fields, "parent")) {
    const parent = requireOptionalId(fields.parent, `${path}.fields.parent`);
    if (parent !== null) {
      assertNodeExists(document, parent, `${path}.fields.parent`);
      if (parent === id) {
        fail("invalid_value", `${path}.fields.parent must not be the node itself`, {
          path: `${path}.fields.parent`,
        });
      }
      if (wouldCycle(document, id, parent)) {
        fail("invalid_value", `${path}.fields.parent would create a cycle`, {
          path: `${path}.fields.parent`,
          parent,
          node: id,
        });
      }
    }
    node.parent = parent;
  }
  if (Object.hasOwn(fields, "rest")) node.rest = requireTransform(fields.rest, `${path}.fields.rest`);
  if (Object.hasOwn(fields, "local")) node.local = requireTransform(fields.local, `${path}.fields.local`);
  if (Object.hasOwn(fields, "length")) {
    node.length =
      fields.length === null ? null : requireFiniteNumber(fields.length, `${path}.fields.length`);
  }
  for (const field of ["inherit_rotation", "inherit_scale"]) {
    if (Object.hasOwn(fields, field)) {
      setInheritanceFlag(node, field, fields[field], `${path}.fields.${field}`);
    }
  }
  return node;
}

function nodeUses(document, id) {
  const child = entriesOf(document, "node").find((node) => node.parent === id);
  if (child) return `Move or delete child joints first (child "${child.id}").`;
  const slot = entriesOf(document, "slot").find((entry) => entry.bone === id);
  if (slot) return `Used by slot "${slot.id}".`;
  for (const clip of entriesOf(document, "clip")) {
    const tracks = isArray(clip.transform_tracks) ? clip.transform_tracks : [];
    if (tracks.some((track) => isPlainObject(track) && track.node === id)) {
      return `Used by a transform track in clip "${clip.id}".`;
    }
  }
  for (const pose of readCollection(document, ["poses"])) {
    if (!isPlainObject(pose) || !isArray(pose.nodes)) continue;
    if (pose.nodes.some((entry) => isPlainObject(entry) && entry.node === id)) {
      return `Used by pose "${pose.id}".`;
    }
  }
  for (const mask of readCollection(document, ["masks"])) {
    if (!isPlainObject(mask) || !isArray(mask.nodes)) continue;
    if (mask.nodes.includes(id)) return `Used by mask "${mask.id}".`;
  }
  for (const constraint of readCollection(document, ["constraints"])) {
    if (!isPlainObject(constraint) || !isPlainObject(constraint.kind)) continue;
    if (constraintNodeRefs(constraint).includes(id)) {
      return `Used by constraint "${constraint.id}".`;
    }
  }
  return null;
}

function deleteNode(document, id, path) {
  const nodes = writableCollection(document, COLLECTIONS.node);
  const node = findUniqueEntry(nodes, id, "node", "document.skeleton.nodes");
  if (node.parent === null) {
    fail("node_in_use", `Root joints cannot be deleted (node "${id}")`, { path, node: id });
  }
  const reason = nodeUses(document, id);
  if (reason !== null) {
    fail("node_in_use", `node "${id}" can not be deleted: ${reason}`, { path, node: id, reason });
  }
  nodes.splice(nodes.indexOf(node), 1);
  return node;
}

function createClip(document, value, path) {
  const fields = requireObject(value, `${path}.value`);
  rejectUnknownKeys(fields, CREATE_FIELDS.clip, `${path}.value`);
  const id = requireId(fields.id, `${path}.value.id`);
  assertUnusedId(document, "clip", id, `${path}.value.id`, "duplicate_id");
  const clip = {
    id,
    name: "",
    duration_s: 1,
    looping: true,
    mask: null,
    transform_tracks: [],
    attachment_tracks: [],
    draw_order_tracks: [],
    color_tracks: [],
    events: [],
  };
  if (Object.hasOwn(fields, "name")) clip.name = requireName(fields.name, `${path}.value.name`);
  if (Object.hasOwn(fields, "duration_s")) {
    const duration = requireFiniteNumber(fields.duration_s, `${path}.value.duration_s`);
    if (!(duration > 0)) {
      fail("invalid_value", `${path}.value.duration_s must be greater than zero`, {
        path: `${path}.value.duration_s`,
      });
    }
    clip.duration_s = duration;
  }
  if (Object.hasOwn(fields, "looping")) {
    clip.looping = requireBoolean(fields.looping, `${path}.value.looping`);
  }
  if (Object.hasOwn(fields, "mask")) {
    clip.mask = requireOptionalId(fields.mask, `${path}.value.mask`);
    if (clip.mask !== null) assertMaskExists(document, clip.mask, `${path}.value.mask`);
  }
  writableCollection(document, COLLECTIONS.clip).push(clip);
  return clip;
}

function updateClip(document, id, value, path) {
  const fields = requireObject(value, `${path}.fields`);
  rejectUnknownKeys(fields, UPDATE_FIELDS.clip, `${path}.fields`);
  const clips = writableCollection(document, COLLECTIONS.clip);
  const clip = findUniqueEntry(clips, id, "clip", "document.clips");
  if (Object.hasOwn(fields, "name")) clip.name = requireName(fields.name, `${path}.fields.name`);
  if (Object.hasOwn(fields, "duration_s")) {
    const duration = requireFiniteNumber(fields.duration_s, `${path}.fields.duration_s`);
    if (!(duration > 0)) {
      fail("invalid_value", `${path}.fields.duration_s must be greater than zero`, {
        path: `${path}.fields.duration_s`,
      });
    }
    clip.duration_s = duration;
  }
  if (Object.hasOwn(fields, "looping")) {
    clip.looping = requireBoolean(fields.looping, `${path}.fields.looping`);
  }
  if (Object.hasOwn(fields, "mask")) {
    const mask = requireOptionalId(fields.mask, `${path}.fields.mask`);
    if (mask !== null) assertMaskExists(document, mask, `${path}.fields.mask`);
    clip.mask = mask;
  }
  return clip;
}

function deleteClip(document, id) {
  const clips = writableCollection(document, COLLECTIONS.clip);
  const clip = findUniqueEntry(clips, id, "clip", "document.clips");
  clips.splice(clips.indexOf(clip), 1);
  return clip;
}

function duplicateClipId(document, sourceId) {
  const used = usedIds(document, "clip");
  const base = `${sourceId}-copy`;
  if (!used.has(base)) return base;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}-${index}`;
    if (!used.has(candidate)) return candidate;
  }
  return fail("duplicate_id", `no free duplicate id for clip "${sourceId}"`, { clip: sourceId });
}

function duplicateClip(document, id, object, path) {
  const clips = writableCollection(document, COLLECTIONS.clip);
  const source = findUniqueEntry(clips, id, "clip", "document.clips");
  const newId = Object.hasOwn(object, "newId")
    ? requireId(object.newId, `${path}.newId`)
    : duplicateClipId(document, id);
  assertUnusedId(document, "clip", newId, `${path}.newId`, "duplicate_id");
  const copy = cloneValue(source);
  copy.id = newId;
  if (Object.hasOwn(object, "name")) {
    copy.name = requireName(object.name, `${path}.name`);
  } else if (typeof source.name === "string") {
    copy.name = source.name.length === 0 ? "" : `${source.name} copy`;
  }
  clips.push(copy);
  return copy;
}

const BLEND_MODE_SET = new Set(BLEND_MODES);

/// Validate an authored slot blend mode. `normal` is accepted but stored by
/// omission so a default slot keeps the legacy document shape.
function applyBlendMode(fields, slot, path) {
  if (!Object.hasOwn(fields, "blend_mode")) return;
  const value = fields.blend_mode;
  if (typeof value !== "string" || !BLEND_MODE_SET.has(value)) {
    fail(
      "invalid_value",
      `${path}.blend_mode "${String(value)}" is not one of ${BLEND_MODES.join(", ")}`,
      { path: `${path}.blend_mode` },
    );
  }
  if (value === "normal") {
    delete slot.blend_mode;
  } else {
    slot.blend_mode = value;
  }
}

/// Accepted slot tint channels, in wire order.
const TINT_CHANNELS = Object.freeze(["r", "g", "b", "a"]);

/// Validate an authored slot RGBA tint. Every channel is a finite number in
/// `0..=1`; the identity white with alpha 1, or an explicit `null`, removes
/// the field so a default slot keeps the legacy document shape.
function applyTint(fields, slot, path) {
  if (!Object.hasOwn(fields, "tint")) return;
  if (fields.tint === null) {
    delete slot.tint;
    return;
  }
  const tint = requireObject(fields.tint, `${path}.tint`);
  rejectUnknownKeys(tint, TINT_CHANNELS, `${path}.tint`);
  const next = {};
  for (const channel of TINT_CHANNELS) {
    const value = requireFiniteNumber(tint[channel], `${path}.tint.${channel}`);
    if (value < 0 || value > 1) {
      fail("invalid_value", `${path}.tint.${channel} must be within 0..=1`, {
        path: `${path}.tint.${channel}`,
      });
    }
    next[channel] = value;
  }
  if (next.r === 1 && next.g === 1 && next.b === 1 && next.a === 1) {
    delete slot.tint;
  } else {
    slot.tint = next;
  }
}

/// Validate an authored dark end of the two-color slot tint.
///
/// Every channel is a finite number in `0..=1`. A dark end is optional and
/// carries meaning even when it is white, so it is stored as authored; an
/// explicit `null` removes the field and restores the legacy single tint.
function applyDarkTint(fields, slot, path) {
  if (!Object.hasOwn(fields, "dark_tint")) return;
  if (fields.dark_tint === null) {
    delete slot.dark_tint;
    return;
  }
  const dark = requireObject(fields.dark_tint, `${path}.dark_tint`);
  rejectUnknownKeys(dark, TINT_CHANNELS, `${path}.dark_tint`);
  const next = {};
  for (const channel of TINT_CHANNELS) {
    const value = requireFiniteNumber(dark[channel], `${path}.dark_tint.${channel}`);
    if (value < 0 || value > 1) {
      fail("invalid_value", `${path}.dark_tint.${channel} must be within 0..=1`, {
        path: `${path}.dark_tint.${channel}`,
      });
    }
    next[channel] = value;
  }
  slot.dark_tint = next;
}

function createSlot(document, value, path) {
  const fields = requireObject(value, `${path}.value`);
  rejectUnknownKeys(fields, CREATE_FIELDS.slot, `${path}.value`);
  const id = requireId(fields.id, `${path}.value.id`);
  assertUnusedId(document, "slot", id, `${path}.value.id`, "duplicate_id");
  if (!Object.hasOwn(fields, "bone")) {
    fail("invalid_argument", `${path}.value.bone is required`, { path: `${path}.value.bone` });
  }
  if (!Object.hasOwn(fields, "layer")) {
    fail("invalid_argument", `${path}.value.layer is required`, { path: `${path}.value.layer` });
  }
  const bone = requireId(fields.bone, `${path}.value.bone`);
  const layer = requireId(fields.layer, `${path}.value.layer`);
  assertNodeExists(document, bone, `${path}.value.bone`);
  assertLayerExists(document, layer, `${path}.value.layer`);
  const slot = {
    id,
    name: "",
    bone,
    layer,
    default_attachment: null,
    draw_order: 0,
  };
  if (Object.hasOwn(fields, "name")) slot.name = requireName(fields.name, `${path}.value.name`);
  if (Object.hasOwn(fields, "draw_order")) {
    const order = requireFiniteNumber(fields.draw_order, `${path}.value.draw_order`);
    if (!Number.isInteger(order) || order < I32_MIN || order > I32_MAX) {
      fail("invalid_value", `${path}.value.draw_order must be a 32-bit integer`, {
        path: `${path}.value.draw_order`,
      });
    }
    slot.draw_order = order;
  }
  applyTint(fields, slot, `${path}.value`);
  applyDarkTint(fields, slot, `${path}.value`);
  applyBlendMode(fields, slot, `${path}.value`);
  writableCollection(document, COLLECTIONS.slot).push(slot);
  if (Object.hasOwn(fields, "default_attachment")) {
    const attachment = requireOptionalId(fields.default_attachment, `${path}.value.default_attachment`);
    if (attachment !== null) {
      assertAttachmentOfSlot(document, slot, attachment, `${path}.value.default_attachment`);
    }
    slot.default_attachment = attachment;
  }
  return slot;
}

function updateSlot(document, id, value, path) {
  const fields = requireObject(value, `${path}.fields`);
  rejectUnknownKeys(fields, UPDATE_FIELDS.slot, `${path}.fields`);
  const slots = writableCollection(document, COLLECTIONS.slot);
  const slot = findUniqueEntry(slots, id, "slot", "document.slots");
  assertLayerUnlocked(document, slot.layer, "slot edit", path);
  if (Object.hasOwn(fields, "name")) slot.name = requireName(fields.name, `${path}.fields.name`);
  if (Object.hasOwn(fields, "bone")) {
    const bone = requireId(fields.bone, `${path}.fields.bone`);
    assertNodeExists(document, bone, `${path}.fields.bone`);
    slot.bone = bone;
  }
  if (Object.hasOwn(fields, "layer")) {
    const layer = requireId(fields.layer, `${path}.fields.layer`);
    assertLayerExists(document, layer, `${path}.fields.layer`);
    slot.layer = layer;
  }
  if (Object.hasOwn(fields, "draw_order")) {
    const order = requireFiniteNumber(fields.draw_order, `${path}.fields.draw_order`);
    if (!Number.isInteger(order) || order < I32_MIN || order > I32_MAX) {
      fail("invalid_value", `${path}.fields.draw_order must be a 32-bit integer`, {
        path: `${path}.fields.draw_order`,
      });
    }
    slot.draw_order = order;
  }
  applyTint(fields, slot, `${path}.fields`);
  applyDarkTint(fields, slot, `${path}.fields`);
  applyBlendMode(fields, slot, `${path}.fields`);
  if (Object.hasOwn(fields, "default_attachment")) {
    const attachment = requireOptionalId(fields.default_attachment, `${path}.fields.default_attachment`);
    if (attachment !== null) {
      assertAttachmentOfSlot(document, slot, attachment, `${path}.fields.default_attachment`);
    }
    slot.default_attachment = attachment;
  }
  return slot;
}

function slotUses(document, slot) {
  const groups = [];
  for (const skin of readCollection(document, ["skins"])) {
    if (!isPlainObject(skin) || !isArray(skin.slots)) continue;
    for (const group of skin.slots) {
      if (isPlainObject(group) && group.slot === slot.id) groups.push({ skin, group });
    }
  }
  if (groups.length !== 1 || (isArray(groups[0].group.attachments) ? groups[0].group.attachments.length : 0) !== 1) {
    return `Other attachments or skins use this slot (${groups.length} skin group(s)).`;
  }
  for (const mask of readCollection(document, ["masks"])) {
    if (isPlainObject(mask) && isArray(mask.slots) && mask.slots.includes(slot.id)) {
      return `Used by mask "${mask.id}".`;
    }
  }
  for (const clip of entriesOf(document, "clip")) {
    const drawOrder = isArray(clip.draw_order_tracks) ? clip.draw_order_tracks : [];
    const attachment = isArray(clip.attachment_tracks) ? clip.attachment_tracks : [];
    if (drawOrder.some((track) => isPlainObject(track) && track.slot === slot.id)) {
      return `Used by a draw order track in clip "${clip.id}".`;
    }
    const keyed = attachment.some(
      (track) =>
        isPlainObject(track) &&
        (track.slot === slot.id ||
          (isArray(track.keys) &&
            track.keys.some(
              (key) => isPlainObject(key) && key.attachment === slot.default_attachment,
            ))),
    );
    if (keyed) return `Used by an attachment track in clip "${clip.id}".`;
    const color = isArray(clip.color_tracks) ? clip.color_tracks : [];
    if (color.some((track) => isPlainObject(track) && track.slot === slot.id)) {
      return `Used by a color track in clip "${clip.id}".`;
    }
  }
  return { skin: groups[0].skin, group: groups[0].group };
}

function deleteSlot(document, id, path) {
  const slots = writableCollection(document, COLLECTIONS.slot);
  const slot = findUniqueEntry(slots, id, "slot", "document.slots");
  assertLayerUnlocked(document, slot.layer, "slot removal", path);
  const usage = slotUses(document, slot);
  if (typeof usage === "string") {
    fail("slot_in_use", `slot "${id}" can not be deleted: ${usage}`, { path, slot: id, reason: usage });
  }
  // Cascade the single owning skin group, matching the editor's slot removal,
  // which drops the slot and its group in one commit.
  const group = usage.group;
  const skin = usage.skin;
  const groups = skin.slots;
  groups.splice(groups.indexOf(group), 1);
  slots.splice(slots.indexOf(slot), 1);
  return { slot, skin: skin.id, skin_groups_removed: 1 };
}

function createLayer(document, value, path) {
  const fields = requireObject(value, `${path}.value`);
  rejectUnknownKeys(fields, CREATE_FIELDS.layer, `${path}.value`);
  const id = requireId(fields.id, `${path}.value.id`);
  assertUnusedId(document, "layer", id, `${path}.value.id`, "duplicate_layer_id");
  if (!Object.hasOwn(fields, "name")) {
    fail("invalid_argument", `${path}.value.name is required`, { path: `${path}.value.name` });
  }
  const layer = {
    id,
    name: requireName(fields.name, `${path}.value.name`, { required: true }),
    visible: true,
    locked: false,
    mask: null,
  };
  if (Object.hasOwn(fields, "visible")) {
    layer.visible = requireBoolean(fields.visible, `${path}.value.visible`);
  }
  if (Object.hasOwn(fields, "locked")) {
    layer.locked = requireBoolean(fields.locked, `${path}.value.locked`);
  }
  if (Object.hasOwn(fields, "mask")) {
    layer.mask = requireOptionalId(fields.mask, `${path}.value.mask`);
    if (layer.mask !== null) assertMaskExists(document, layer.mask, `${path}.value.mask`);
  }
  writableCollection(document, COLLECTIONS.layer).push(layer);
  return layer;
}

function updateLayer(document, id, value, path) {
  const fields = requireObject(value, `${path}.fields`);
  rejectUnknownKeys(fields, UPDATE_FIELDS.layer, `${path}.fields`);
  const layers = writableCollection(document, COLLECTIONS.layer);
  const layer = findUniqueEntry(layers, id, "layer", "document.layers");
  assertLayerUnlocked(document, id, "layer edit", path);
  if (Object.hasOwn(fields, "name")) {
    layer.name = requireName(fields.name, `${path}.fields.name`, { required: true });
  }
  if (Object.hasOwn(fields, "visible")) {
    layer.visible = requireBoolean(fields.visible, `${path}.fields.visible`);
  }
  if (Object.hasOwn(fields, "locked")) {
    layer.locked = requireBoolean(fields.locked, `${path}.fields.locked`);
  }
  if (Object.hasOwn(fields, "mask")) {
    const mask = requireOptionalId(fields.mask, `${path}.fields.mask`);
    if (mask !== null) assertMaskExists(document, mask, `${path}.fields.mask`);
    layer.mask = mask;
  }
  return layer;
}

function deleteLayer(document, id, path) {
  const layers = writableCollection(document, COLLECTIONS.layer);
  const layer = findUniqueEntry(layers, id, "layer", "document.layers");
  assertLayerUnlocked(document, id, "layer removal", path);
  const holders = entriesOf(document, "slot")
    .filter((slot) => slot.layer === id)
    .map((slot) => slot.id);
  if (holders.length > 0) {
    fail(
      "layer_in_use",
      `layer "${id}" still owns ${holders.length} slot(s): ${holders.join(", ")}`,
      { path, layer: id, slots: holders, count: holders.length },
    );
  }
  layers.splice(layers.indexOf(layer), 1);
  return layer;
}

function createClipMask(document, value, path) {
  const fields = requireObject(value, `${path}.value`);
  rejectUnknownKeys(fields, CREATE_FIELDS.clip_mask, `${path}.value`);
  const id = requireId(fields.id, `${path}.value.id`);
  assertUnusedId(document, "clip_mask", id, `${path}.value.id`, "duplicate_clip_mask_id");
  for (const required of ["bone", "first", "last", "polygon"]) {
    if (!Object.hasOwn(fields, required)) {
      fail("invalid_argument", `${path}.value.${required} is required`, {
        path: `${path}.value.${required}`,
      });
    }
  }
  const bone = requireId(fields.bone, `${path}.value.bone`);
  assertNodeExists(document, bone, `${path}.value.bone`);
  const first = requireId(fields.first, `${path}.value.first`);
  const last = requireId(fields.last, `${path}.value.last`);
  const range = resolveSlotRange(document, first, last, `${path}.value`);
  const mask = {
    id,
    name: Object.hasOwn(fields, "name")
      ? requireName(fields.name, `${path}.value.name`)
      : "",
    bone,
    polygon: requirePolygon(fields.polygon, `${path}.value.polygon`),
    range,
    invert: Object.hasOwn(fields, "invert")
      ? requireBoolean(fields.invert, `${path}.value.invert`)
      : false,
  };
  writableCollection(document, COLLECTIONS.clip_mask).push(mask);
  return mask;
}

function updateClipMask(document, id, value, path) {
  const fields = requireObject(value, `${path}.fields`);
  rejectUnknownKeys(fields, UPDATE_FIELDS.clip_mask, `${path}.fields`);
  const masks = writableCollection(document, COLLECTIONS.clip_mask);
  const mask = findUniqueEntry(masks, id, "clip_mask", "document.slot_range_masks");
  if (Object.hasOwn(fields, "name")) {
    mask.name = requireName(fields.name, `${path}.fields.name`);
  }
  if (Object.hasOwn(fields, "bone")) {
    const bone = requireId(fields.bone, `${path}.fields.bone`);
    assertNodeExists(document, bone, `${path}.fields.bone`);
    mask.bone = bone;
  }
  if (Object.hasOwn(fields, "polygon")) {
    mask.polygon = requirePolygon(fields.polygon, `${path}.fields.polygon`);
  }
  const currentRange = isPlainObject(mask.range) ? mask.range : { first: null, last: null };
  const first = Object.hasOwn(fields, "first")
    ? requireId(fields.first, `${path}.fields.first`)
    : currentRange.first;
  const last = Object.hasOwn(fields, "last")
    ? requireId(fields.last, `${path}.fields.last`)
    : currentRange.last;
  if (Object.hasOwn(fields, "first") || Object.hasOwn(fields, "last")) {
    mask.range = resolveSlotRange(document, first, last, `${path}.fields`);
  }
  if (Object.hasOwn(fields, "invert")) {
    mask.invert = requireBoolean(fields.invert, `${path}.fields.invert`);
  }
  return mask;
}

function deleteClipMask(document, id, path) {
  const masks = writableCollection(document, COLLECTIONS.clip_mask);
  const mask = findUniqueEntry(masks, id, "clip_mask", "document.slot_range_masks");
  masks.splice(masks.indexOf(mask), 1);
  return mask;
}

function findClipForEvents(document, clipId) {
  const clips = writableCollection(document, COLLECTIONS.clip);
  const clip = findUniqueEntry(clips, clipId, "clip", "document.clips");
  if (!Object.hasOwn(clip, "events") || clip.events === null) defineKey(clip, "events", []);
  if (!isArray(clip.events)) {
    fail("invalid_value", `clip "${clipId}".events must be an array`, {
      path: `document.clips[${clipId}].events`,
    });
  }
  return clip;
}

function findUniqueEvent(clip, clipId, eventId, path) {
  const matches = clip.events
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => isPlainObject(event) && event.id === eventId);
  if (matches.length === 0) {
    fail("not_found", `clip "${clipId}" has no event "${eventId}"`, {
      path,
      clip: clipId,
      id: eventId,
    });
  }
  if (matches.length > 1) {
    fail(
      "ambiguous_id",
      `clip "${clipId}" has ${matches.length} events with id "${eventId}"`,
      { path, clip: clipId, id: eventId, matches: matches.length },
    );
  }
  return matches[0];
}

function createEvent(document, clipId, value, path) {
  const fields = requireObject(value, `${path}.value`);
  rejectUnknownKeys(fields, CREATE_FIELDS.event, `${path}.value`);
  const id = requireId(fields.id, `${path}.value.id`);
  if (!Object.hasOwn(fields, "time_s")) {
    fail("invalid_argument", `${path}.value.time_s is required`, { path: `${path}.value.time_s` });
  }
  const time = requireFiniteNumber(fields.time_s, `${path}.value.time_s`);
  if (time < 0) {
    fail("invalid_value", `${path}.value.time_s must not be negative`, {
      path: `${path}.value.time_s`,
    });
  }
  const payload = Object.hasOwn(fields, "payload")
    ? requirePayload(fields.payload, `${path}.value.payload`)
    : {};
  const clip = findClipForEvents(document, clipId);
  if (clip.events.some((event) => isPlainObject(event) && event.id === id)) {
    fail("duplicate_id", `clip "${clipId}" already has an event "${id}"`, {
      path: `${path}.value.id`,
      clip: clipId,
      id,
    });
  }
  const event = { id, time_s: time, payload };
  clip.events.push(event);
  return { clip, event };
}

function updateEvent(document, clipId, eventId, value, path) {
  const fields = requireObject(value, `${path}.fields`);
  rejectUnknownKeys(fields, UPDATE_FIELDS.event, `${path}.fields`);
  const clip = findClipForEvents(document, clipId);
  const { event } = findUniqueEvent(clip, clipId, eventId, path);
  if (Object.hasOwn(fields, "time_s")) {
    const time = requireFiniteNumber(fields.time_s, `${path}.fields.time_s`);
    if (time < 0) {
      fail("invalid_value", `${path}.fields.time_s must not be negative`, {
        path: `${path}.fields.time_s`,
      });
    }
    event.time_s = time;
  }
  if (Object.hasOwn(fields, "payload")) {
    event.payload = requirePayload(fields.payload, `${path}.fields.payload`);
  }
  return { clip, event };
}

function deleteEvent(document, clipId, eventId, path) {
  const clip = findClipForEvents(document, clipId);
  const { event, index } = findUniqueEvent(clip, clipId, eventId, path);
  clip.events.splice(index, 1);
  return { clip, event };
}

/** Slot group that owns `slotId` in any skin, or null. */
function slotGroupOf(document, slotId) {
  for (const skin of readCollection(document, ["skins"])) {
    if (!isPlainObject(skin) || !isArray(skin.slots)) continue;
    for (const group of skin.slots) {
      if (isPlainObject(group) && group.slot === slotId) return group;
    }
  }
  return null;
}

/** Locate one attachment record by document-wide id, with its owning group. */
function findAttachmentRecord(document, id, path) {
  const matches = [];
  for (const skin of readCollection(document, ["skins"])) {
    if (!isPlainObject(skin) || !isArray(skin.slots)) continue;
    for (const group of skin.slots) {
      if (!isPlainObject(group) || !isArray(group.attachments)) continue;
      for (const attachment of group.attachments) {
        if (isPlainObject(attachment) && attachment.id === id) {
          matches.push({ attachment, group });
        }
      }
    }
  }
  if (matches.length === 0) fail("not_found", `attachment "${id}" does not exist`, { kind: "attachment", id, path });
  if (matches.length > 1) {
    fail("ambiguous_id", `attachment id "${id}" appears ${matches.length} times`, {
      kind: "attachment",
      id,
      path,
      matches: matches.length,
    });
  }
  return matches[0];
}

/** The `[x, y, width, height]` source-pixel region a region edit carries. */
function normalizeAttachmentRegion(value, path) {
  if (value === null) return null;
  const list = requireArray(value, path);
  if (list.length !== 4) fail("invalid_value", `${path} must hold four numbers`, { path });
  return list.map((entry, index) => {
    const number = requireFiniteNumber(entry, `${path}[${index}]`);
    if (!Number.isInteger(number) || number < 0 || number > 65535) {
      fail("invalid_value", `${path}[${index}] must be a whole number in 0..=65535`, {
        path: `${path}[${index}]`,
      });
    }
    return number;
  });
}

/** One positive displayed size in rig units. */
function normalizeAttachmentSize(value, path) {
  const object = requireObject(value, path);
  rejectUnknownKeys(object, ["x", "y"], path);
  const x = requireFiniteNumber(object.x, `${path}.x`);
  const y = requireFiniteNumber(object.y, `${path}.y`);
  if (!(x > 0) || !(y > 0)) {
    fail("invalid_value", `${path} must be positive`, { path });
  }
  return { x, y };
}

/** The pivot offset and rotation an attachment carries. */
function normalizeAttachmentPivot(value, path) {
  const object = requireObject(value, path);
  rejectUnknownKeys(object, ["offset", "rotation_rad"], path);
  const offset = requireObject(object.offset, `${path}.offset`);
  rejectUnknownKeys(offset, ["x", "y"], `${path}.offset`);
  const rotation =
    object.rotation_rad === undefined
      ? 0
      : requireFiniteNumber(object.rotation_rad, `${path}.rotation_rad`);
  return {
    offset: {
      x: requireFiniteNumber(offset.x, `${path}.offset.x`),
      y: requireFiniteNumber(offset.y, `${path}.offset.y`),
    },
    rotation_rad: rotation,
  };
}

/** Create one whole-image or packed-region image attachment. */
function createAttachment(document, value, path) {
  const fields = requireObject(value, `${path}.value`);
  rejectUnknownKeys(fields, CREATE_FIELDS.attachment, `${path}.value`);
  const slotId = requireId(fields.slot, `${path}.value.slot`);
  const id = requireId(fields.id, `${path}.value.id`);
  const asset = requireId(fields.asset, `${path}.value.asset`);
  assertSlotExists(document, slotId, `${path}.value.slot`);
  assertUnusedId(document, "attachment", id, `${path}.value.id`, "duplicate_id");
  const group = slotGroupOf(document, slotId);
  if (group === null) {
    fail("not_found", `slot "${slotId}" has no skin group`, {
      kind: "slot",
      id: slotId,
      path: `${path}.value.slot`,
    });
  }
  const region = Object.hasOwn(fields, "region")
    ? normalizeAttachmentRegion(fields.region, `${path}.value.region`)
    : null;
  const size = normalizeAttachmentSize(fields.size, `${path}.value.size`);
  const pivot = Object.hasOwn(fields, "pivot")
    ? normalizeAttachmentPivot(fields.pivot, `${path}.value.pivot`)
    : { offset: { x: 0, y: 0 }, rotation_rad: 0 };
  const attachment = {
    id,
    name: typeof fields.name === "string" ? fields.name : "",
    pivot,
    kind: { kind: "image", asset, region, size },
  };
  if (!isArray(group.attachments)) group.attachments = [];
  group.attachments.push(attachment);
  return { id, slot: slotId };
}

/** Edit an image attachment's region, pivot, size or owning slot. */
function updateAttachment(document, id, fields, path) {
  const value = requireObject(fields, `${path}.fields`);
  rejectUnknownKeys(value, UPDATE_FIELDS.attachment, `${path}.fields`);
  const { attachment, group } = findAttachmentRecord(document, id, `${path}.id`);
  if (!Object.hasOwn(value, "region") && !Object.hasOwn(value, "pivot") && !Object.hasOwn(value, "size") && !Object.hasOwn(value, "slot") && !Object.hasOwn(value, "name")) {
    fail("invalid_argument", `${path}.fields must name at least one attachment field`, {
      path: `${path}.fields`,
    });
  }
  if (Object.hasOwn(value, "name")) {
    attachment.name = requireString(value.name, `${path}.fields.name`);
  }
  if (Object.hasOwn(value, "slot")) {
    moveAttachment(document, attachment, group, requireId(value.slot, `${path}.fields.slot`), path);
  }
  const changesGeometry =
    Object.hasOwn(value, "region") ||
    Object.hasOwn(value, "pivot") ||
    Object.hasOwn(value, "size");
  if (!changesGeometry) return { id, slot: currentSlotOf(document, attachment) };
  if (!isPlainObject(attachment.kind) || attachment.kind.kind !== "image") {
    fail("invalid_argument", `attachment "${id}" is not an image attachment`, {
      kind: "attachment",
      id,
      path,
    });
  }
  const kind = attachment.kind;
  const hadRegion = isArray(kind.region);
  if (Object.hasOwn(value, "region")) {
    const region = normalizeAttachmentRegion(value.region, `${path}.fields.region`);
    if (region === null && hadRegion && !Object.hasOwn(value, "size")) {
      fail(
        "invalid_argument",
        `clearing the region of ${id} needs an explicit displayed size`,
        { kind: "attachment", id, path: `${path}.fields.region` },
      );
    }
    kind.region = region;
  }
  if (Object.hasOwn(value, "size")) {
    kind.size = normalizeAttachmentSize(value.size, `${path}.fields.size`);
  }
  if (Object.hasOwn(value, "pivot")) {
    attachment.pivot = normalizeAttachmentPivot(value.pivot, `${path}.fields.pivot`);
  }
  return { id, slot: currentSlotOf(document, attachment) };
}

/** Slot currently holding one attachment record. */
function currentSlotOf(document, attachment) {
  for (const skin of readCollection(document, ["skins"])) {
    if (!isPlainObject(skin) || !isArray(skin.slots)) continue;
    for (const group of skin.slots) {
      if (isPlainObject(group) && isArray(group.attachments) && group.attachments.includes(attachment)) {
        return group.slot;
      }
    }
  }
  return null;
}

/** Move one attachment record to another slot, keeping the record untouched. */
function moveAttachment(document, attachment, group, targetSlotId, path) {
  const sourceSlot = group.slot;
  if (targetSlotId === sourceSlot) {
    fail("invalid_argument", `${path}.fields.slot must differ from the owning slot`, {
      path: `${path}.fields.slot`,
    });
  }
  assertSlotExists(document, targetSlotId, `${path}.fields.slot`);
  const target = slotGroupOf(document, targetSlotId);
  if (target === null) {
    fail("not_found", `slot "${targetSlotId}" has no skin group`, {
      kind: "slot",
      id: targetSlotId,
      path: `${path}.fields.slot`,
    });
  }
  const kindName = isPlainObject(attachment.kind) ? attachment.kind.kind : null;
  if (kindName === "linked_mesh") {
    fail("invalid_argument", `attachment "${attachment.id}" is a linked mesh and keeps its slot`, {
      kind: "attachment",
      id: attachment.id,
      path,
    });
  }
  for (const skin of readCollection(document, ["skins"])) {
    if (!isPlainObject(skin) || !isArray(skin.slots)) continue;
    for (const candidate of skin.slots) {
      if (!isPlainObject(candidate) || !isArray(candidate.attachments)) continue;
      for (const other of candidate.attachments) {
        if (isPlainObject(other) && other.kind?.kind === "linked_mesh" && other.kind.source === attachment.id) {
          fail("invalid_argument", `attachment "${attachment.id}" is the source of a linked mesh and keeps its slot`, {
            kind: "attachment",
            id: attachment.id,
            path,
          });
        }
      }
    }
  }
  if (isArray(target.attachments) && target.attachments.some((entry) => isPlainObject(entry) && entry.id === attachment.id)) {
    fail("duplicate_id", `slot "${targetSlotId}" already holds attachment "${attachment.id}"`, {
      kind: "attachment",
      id: attachment.id,
      path: `${path}.fields.slot`,
    });
  }
  if (group.default_attachment === attachment.id) {
    fail("invalid_argument", `attachment "${attachment.id}" is the slot default and keeps its slot`, {
      kind: "attachment",
      id: attachment.id,
      path,
    });
  }
  const slot = readCollection(document, COLLECTIONS.slot).find((entry) => entry.id === sourceSlot);
  if (isPlainObject(slot) && slot.default_attachment === attachment.id) {
    fail("invalid_argument", `attachment "${attachment.id}" is the slot default and keeps its slot`, {
      kind: "attachment",
      id: attachment.id,
      path,
    });
  }
  group.attachments.splice(group.attachments.indexOf(attachment), 1);
  if (!isArray(target.attachments)) target.attachments = [];
  target.attachments.push(attachment);
}

/** Assign dense draw order from one ordered list of every slot. */
function applySlotOrder(document, value, path) {
  const list = requireArray(value, `${path}.order`);
  const slots = entriesOf(document, "slot");
  const known = new Set(slots.map((slot) => slot.id));
  const order = list.map((entry, index) => requireId(entry, `${path}.order[${index}]`));
  if (new Set(order).size !== order.length) {
    fail("invalid_argument", `${path}.order repeats a slot id`, { path: `${path}.order` });
  }
  if (order.length !== known.size) {
    fail(
      "invalid_argument",
      `${path}.order must name every slot exactly once (${known.size} slots, ${order.length} named)`,
      { path: `${path}.order`, expected: known.size, actual: order.length },
    );
  }
  for (const id of order) {
    if (!known.has(id)) {
      fail("unknown_id", `${path}.order names unknown slot "${id}"`, {
        kind: "slot",
        id,
        path: `${path}.order`,
      });
    }
  }
  for (const slot of slots) slot.draw_order = order.indexOf(slot.id);
  return order;
}

function applyOperation(document, index, operation) {
  const normalized = normalizeOperation(operation, index);
  const { op, kind, clip, object, path } = normalized;
  const idField = Object.hasOwn(object, "id") ? object.id : null;

  if (op === "build_skeleton") {
    const compiled = compileSkeletonAnnotations(
      document,
      { anchors: object.anchors, links: object.links },
      path,
    );
    const created = [];
    for (const compiledOp of compiled) {
      const result = applyOperation(document, index, compiledOp);
      created.push(result.id);
    }
    return { index, op, kind: "node", id: created[0] ?? null, created };
  }
  if (op === "set_annotation" || op === "remove_annotation") {
    const target = normalized.target;
    if (!annotationTargetResolves(document, target)) {
      fail(
        "dangling_reference",
        `${path}.target references unknown ${target.kind} "${target.id}"${
          target.clip === null ? "" : ` in clip "${target.clip}"`
        }`,
        { path: `${path}.target`, kind: target.kind, id: target.id, clip: target.clip },
      );
    }
    if (op === "remove_annotation") {
      return {
        index,
        op,
        kind: target.kind,
        id: target.id,
        target,
        stored: false,
        removed: removeObjectAnnotation(document, target),
      };
    }
    const roles = Object.hasOwn(object, "roles")
      ? normalizeAnnotationLabels(object.roles, `${path}.roles`)
      : [];
    const tags = Object.hasOwn(object, "tags")
      ? normalizeAnnotationLabels(object.tags, `${path}.tags`)
      : [];
    const stored = setObjectAnnotation(document, target, roles, tags);
    return { index, op, kind: target.kind, id: target.id, target, stored };
  }
  if (op === "set_slot_order") {
    const changed = applySlotOrder(document, object.order, path);
    return { index, op, kind: "slot", id: null, order: changed };
  }


  if (op === "duplicate") {
    if (idField === null) {
      fail("invalid_argument", `${path}.id is required`, { path: `${path}.id` });
    }
    const sourceId = requireId(idField, `${path}.id`);
    const copy = duplicateClip(document, sourceId, object, path);
    return { index, op, kind, id: sourceId, newId: copy.id };
  }

  if (op === "create") {
    assertKindEditable(kind);
    if (!Object.hasOwn(object, "value")) {
      fail("invalid_argument", `${path}.value is required`, { path: `${path}.value` });
    }
    switch (kind) {
      case "node": {
        const node = createNode(document, object.value, path);
        return { index, op, kind, id: node.id };
      }
      case "clip": {
        const created = createClip(document, object.value, path);
        return { index, op, kind, id: created.id };
      }
      case "slot": {
        const slot = createSlot(document, object.value, path);
        return { index, op, kind, id: slot.id };
      }
      case "layer": {
        const layer = createLayer(document, object.value, path);
        return { index, op, kind, id: layer.id };
      }
      case "clip_mask": {
        const mask = createClipMask(document, object.value, path);
        return { index, op, kind, id: mask.id };
      }
      case "event": {
        const { event } = createEvent(document, clip, object.value, path);
        return { index, op, kind, id: event.id, clip };
      }
      case "attachment": {
        const attachment = createAttachment(document, object.value, path);
        return { index, op, kind, id: attachment.id, slot: attachment.slot };
      }
      default:
        return fail("unsupported_operation", `${path}: create does not support kind "${kind}"`, {
          path,
          kind,
        });
    }
  }

  if (kind === "event" && idField === null) {
    fail("invalid_argument", `${path}.id is required`, { path: `${path}.id` });
  }
  const id = idField === null ? null : requireString(idField, `${path}.id`);

  if (op === "update") {
    assertKindEditable(kind);
    if (!Object.hasOwn(object, "fields")) {
      fail("invalid_argument", `${path}.fields is required`, { path: `${path}.fields` });
    }
    const fields = object.fields;
    if (isPlainObject(fields) && Object.hasOwn(fields, "id")) {
      fail("id_rename", `${path}.fields.id is refused: ids are stable`, {
        path: `${path}.fields.id`,
        id,
      });
    }
    switch (kind) {
      case "node": {
        const node = updateNode(document, requireId(id, `${path}.id`), fields, path);
        return { index, op, kind, id: node.id };
      }
      case "clip": {
        const updated = updateClip(document, requireId(id, `${path}.id`), fields, path);
        return { index, op, kind, id: updated.id };
      }
      case "slot": {
        const updated = updateSlot(document, requireId(id, `${path}.id`), fields, path);
        return { index, op, kind, id: updated.id };
      }
      case "layer": {
        const updated = updateLayer(document, requireId(id, `${path}.id`), fields, path);
        return { index, op, kind, id: updated.id };
      }
      case "clip_mask": {
        const updated = updateClipMask(document, requireId(id, `${path}.id`), fields, path);
        return { index, op, kind, id: updated.id };
      }
      case "event": {
        const updated = updateEvent(document, clip, requireId(id, `${path}.id`), fields, path);
        return { index, op, kind, id: updated.event.id, clip };
      }
      case "attachment": {
        const updated = updateAttachment(document, requireId(id, `${path}.id`), fields, path);
        return { index, op, kind, id: updated.id, slot: updated.slot };
      }
      default:
        return fail("unsupported_operation", `${path}: update does not support kind "${kind}"`, {
          path,
          kind,
        });
    }
  }

  // delete
  assertKindEditable(kind);
  switch (kind) {
    case "node": {
      const node = deleteNode(document, requireId(id, `${path}.id`), path);
      return { index, op, kind, id: node.id };
    }
    case "clip": {
      const removed = deleteClip(document, requireId(id, `${path}.id`));
      return { index, op, kind, id: removed.id };
    }
    case "slot": {
      const removed = deleteSlot(document, requireId(id, `${path}.id`), path);
      return {
        index,
        op,
        kind,
        id: removed.slot.id,
        skin: removed.skin,
        skin_groups_removed: removed.skin_groups_removed,
      };
    }
    case "layer": {
      const removed = deleteLayer(document, requireId(id, `${path}.id`), path);
      return { index, op, kind, id: removed.id };
    }
    case "clip_mask": {
      const removed = deleteClipMask(document, requireId(id, `${path}.id`), path);
      return { index, op, kind, id: removed.id };
    }
    case "event": {
      const removed = deleteEvent(document, clip, requireId(id, `${path}.id`), path);
      return { index, op, kind, id: removed.event.id, clip };
    }
    default:
      return fail("unsupported_operation", `${path}: delete does not support kind "${kind}"`, {
        path,
        kind,
      });
  }
}

/**
 * Apply `operations` and return the resulting whole document.
 *
 * The returned object is `{document, applied, counts}`. `document` is a fresh
 * plain object suitable for one `replace_document`; the input is untouched.
 * Any refusal throws `TargetsError` and no document is produced.
 */
export function patchTargets(document, operations) {
  const doc = requireDocument(document);
  const list = requireArray(operations ?? [], "operations");
  assertNoForbiddenKeys(list, "operations");
  for (const [index, operation] of list.entries()) {
    requireObject(operation, `operations[${index}]`);
    if (Object.hasOwn(operation, "op")) {
      const op = requireString(operation.op, `operations[${index}].op`);
      if (Object.hasOwn(OP_FIELDS, op)) {
        rejectUnknownKeys(operation, OP_FIELDS[op], `operations[${index}]`);
      }
    }
    for (const key of ["value", "fields"]) {
      if (Object.hasOwn(operation, key)) requireObject(operation[key], `operations[${index}].${key}`);
    }
  }

  const working = cloneValue(doc);
  const applied = [];
  for (const [index, operation] of list.entries()) {
    applied.push(applyOperation(working, index, operation));
  }
  // A delete in this patch may have removed an annotated object; drop those
  // entries before validation so the edit stays atomic instead of failing.
  dropDanglingAnnotations(working);

  const before = collectViolations(doc);
  const after = collectViolations(working);
  const known = new Set(before.map((violation) => violation.key));
  const introduced = after.filter((violation) => !known.has(violation.key));
  if (introduced.length > 0) {
    const first = introduced[0];
    fail(first.code, `patch would leave an invalid document: ${first.message}`, {
      violation: first,
      violations: introduced.slice(0, 8),
      count: introduced.length,
    });
  }

  const required = Math.max(tintRequiredVersion(working), clipMaskRequiredVersion(working));
  if (required > (working.schema_version ?? 1)) working.schema_version = required;

  return { document: working, applied, counts: countsOf(working) };
}

/// Smallest schema version that can carry the RGBA tint constructs this patch
/// may author. A patch that only edits older fields leaves the version alone.
const TINT_SCHEMA_VERSION = 7;

/// Smallest schema version that can carry a slot range clipping mask (v4) or
/// its animated clip tracks (v9). A patch that authors or updates a mask
/// upgrades the document in the same revision; removing one leaves it alone.
const CLIP_MASK_SCHEMA_VERSION = 4;
const ANIMATED_CLIP_MASK_SCHEMA_VERSION = 9;

function clipMaskRequiredVersion(document) {
  let required = 0;
  for (const mask of readCollection(document, ["slot_range_masks"])) {
    if (!isPlainObject(mask)) continue;
    required = Math.max(required, CLIP_MASK_SCHEMA_VERSION);
    if (isArray(mask.clip_tracks) && mask.clip_tracks.length > 0) {
      required = Math.max(required, ANIMATED_CLIP_MASK_SCHEMA_VERSION);
    }
  }
  return required;
}

function tintRequiredVersion(document) {
  const tinted = entriesOf(document, "slot").some(
    (slot) =>
      isPlainObject(slot) && (isPlainObject(slot.tint) || isPlainObject(slot.dark_tint)),
  );
  const keyed = entriesOf(document, "clip").some(
    (clip) =>
      isPlainObject(clip) && isArray(clip.color_tracks) && clip.color_tracks.length > 0,
  );
  const locked = isArray(document.locked_color_keys) && document.locked_color_keys.length > 0;
  return tinted || keyed || locked ? TINT_SCHEMA_VERSION : 0;
}

// --- whole-document reference scan -----------------------------------------
//
// The scan is a pre/post diff: it exists to refuse a patch that *introduces* an
// invalid document, not to police documents that already loaded. Violations are
// keyed by semantic ids so that an insertion or removal elsewhere in a list does
// not turn a pre-existing violation into a false "new" one.

function constraintNodeRefs(constraint) {
  const refs = [];
  const kind = constraint.kind;
  if (!isPlainObject(kind)) return refs;
  if (isArray(kind.chain)) {
    for (const node of kind.chain) if (typeof node === "string") refs.push(node);
  }
  for (const key of ["target", "node", "root", "mid", "tip", "source", "pole_node"]) {
    if (typeof kind[key] === "string") refs.push(kind[key]);
  }
  return refs;
}

function collectViolations(document) {
  const violations = [];
  const push = (code, key, path, message) =>
    violations.push({ code, key, path, message });

  const nodes = readCollection(document, ["skeleton", "nodes"]);
  const nodeIds = new Set();
  for (const node of nodes) {
    if (!isPlainObject(node) || typeof node.id !== "string") {
      push("invalid_entry", "node:#malformed", "skeleton.nodes", "node entry is not an object with an id");
      continue;
    }
    if (!ID_PATTERN.test(node.id) || node.id.length > MAX_ID_LEN) {
      push("invalid_id", `node:${node.id}:id`, "skeleton.nodes", `node id "${node.id}" is invalid`);
    }
    if (nodeIds.has(node.id)) {
      push("duplicate_id", `node:${node.id}:unique`, "skeleton.nodes", `node id "${node.id}" is repeated`);
    }
    nodeIds.add(node.id);
  }
  for (const node of nodes) {
    if (!isPlainObject(node) || typeof node.id !== "string") continue;
    const parent = node.parent ?? null;
    if (parent !== null && !nodeIds.has(parent)) {
      push(
        "dangling_reference",
        `node:${node.id}:parent:${parent}`,
        "skeleton.nodes",
        `node "${node.id}" has unknown parent "${parent}"`,
      );
    }
    if (parent === node.id) {
      push("invalid_value", `node:${node.id}:self_parent`, "skeleton.nodes", `node "${node.id}" is its own parent`);
    }
  }
  // cycle detection, keyed by the node where the walk closes
  const parentOf = new Map(
    nodes
      .filter((node) => isPlainObject(node) && typeof node.id === "string")
      .map((node) => [node.id, node.parent ?? null]),
  );
  for (const id of parentOf.keys()) {
    const seen = new Set([id]);
    let cursor = parentOf.get(id);
    while (cursor !== null && cursor !== undefined) {
      if (seen.has(cursor)) {
        push("invalid_value", `node:${id}:cycle`, "skeleton.nodes", `node "${id}" is in a parent cycle`);
        break;
      }
      seen.add(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
  }

  const slots = readCollection(document, ["slots"]);
  const layerIds = new Set(
    readCollection(document, ["layers"])
      .filter((layer) => isPlainObject(layer) && typeof layer.id === "string")
      .map((layer) => layer.id),
  );
  const maskIds = new Set(
    readCollection(document, ["masks"])
      .filter((mask) => isPlainObject(mask) && typeof mask.id === "string")
      .map((mask) => mask.id),
  );
  const slotIds = new Set();
  for (const slot of slots) {
    if (!isPlainObject(slot) || typeof slot.id !== "string") {
      push("invalid_entry", "slot:#malformed", "slots", "slot entry is not an object with an id");
      continue;
    }
    if (!ID_PATTERN.test(slot.id) || slot.id.length > MAX_ID_LEN) {
      push("invalid_id", `slot:${slot.id}:id`, "slots", `slot id "${slot.id}" is invalid`);
    }
    if (slotIds.has(slot.id)) {
      push("duplicate_id", `slot:${slot.id}:unique`, "slots", `slot id "${slot.id}" is repeated`);
    }
    slotIds.add(slot.id);
    if (typeof slot.bone === "string" && !nodeIds.has(slot.bone)) {
      push(
        "dangling_reference",
        `slot:${slot.id}:bone:${slot.bone}`,
        "slots",
        `slot "${slot.id}" uses unknown node "${slot.bone}"`,
      );
    }
    if (typeof slot.layer === "string" && !layerIds.has(slot.layer)) {
      push(
        "dangling_reference",
        `slot:${slot.id}:layer:${slot.layer}`,
        "slots",
        `slot "${slot.id}" uses unknown layer "${slot.layer}"`,
      );
    }
    if (
      Object.hasOwn(slot, "blend_mode") &&
      (typeof slot.blend_mode !== "string" || !BLEND_MODE_SET.has(slot.blend_mode))
    ) {
      push(
        "invalid_value",
        `slot:${slot.id}:blend_mode`,
        "slots",
        `slot "${slot.id}" blend_mode must be one of ${BLEND_MODES.join(", ")}`,
      );
    }
  }

  const attachments = attachmentsBySlot(document);
  for (const slot of slots) {
    if (!isPlainObject(slot) || typeof slot.id !== "string") continue;
    const attachment = slot.default_attachment ?? null;
    if (attachment === null) continue;
    const owned = attachments.get(slot.id) ?? [];
    if (!owned.includes(attachment)) {
      push(
        "dangling_reference",
        `slot:${slot.id}:default_attachment:${attachment}`,
        "slots",
        `slot "${slot.id}" defaults to attachment "${attachment}" it does not own`,
      );
    }
  }
  const defaultSkin = typeof document.default_skin === "string" ? document.default_skin : null;
  if (defaultSkin !== null) {
    const skin = readCollection(document, ["skins"]).find(
      (entry) => isPlainObject(entry) && entry.id === defaultSkin,
    );
    if (skin) {
      const owned = new Set();
      for (const group of isArray(skin.slots) ? skin.slots : []) {
        if (!isPlainObject(group)) continue;
        for (const attachment of isArray(group.attachments) ? group.attachments : []) {
          if (isPlainObject(attachment) && typeof attachment.id === "string") {
            owned.add(`${group.slot}\u0000${attachment.id}`);
          }
        }
      }
      for (const slot of slots) {
        if (!isPlainObject(slot) || typeof slot.id !== "string") continue;
        const attachment = slot.default_attachment ?? null;
        if (attachment === null) continue;
        if (!owned.has(`${slot.id}\u0000${attachment}`)) {
          push(
            "dangling_reference",
            `slot:${slot.id}:default_skin_attachment:${attachment}`,
            "slots",
            `slot "${slot.id}" default attachment "${attachment}" is missing from default skin "${defaultSkin}"`,
          );
        }
      }
    }
  }

  const layerSeen = new Set();
  for (const layer of readCollection(document, ["layers"])) {
    if (!isPlainObject(layer) || typeof layer.id !== "string") {
      push("invalid_entry", "layer:#malformed", "layers", "layer entry is not an object with an id");
      continue;
    }
    if (!ID_PATTERN.test(layer.id) || layer.id.length > MAX_ID_LEN) {
      push("invalid_id", `layer:${layer.id}:id`, "layers", `layer id "${layer.id}" is invalid`);
    }
    if (layerSeen.has(layer.id)) {
      push("duplicate_id", `layer:${layer.id}:unique`, "layers", `layer id "${layer.id}" is repeated`);
    }
    layerSeen.add(layer.id);
    if (layer.mask !== null && layer.mask !== undefined && !maskIds.has(layer.mask)) {
      push(
        "dangling_reference",
        `layer:${layer.id}:mask:${layer.mask}`,
        "layers",
        `layer "${layer.id}" uses unknown mask "${layer.mask}"`,
      );
    }
  }

  for (const mask of readCollection(document, ["masks"])) {
    if (!isPlainObject(mask) || typeof mask.id !== "string") continue;
    for (const node of isArray(mask.nodes) ? mask.nodes : []) {
      if (typeof node === "string" && !nodeIds.has(node)) {
        push(
          "dangling_reference",
          `mask:${mask.id}:node:${node}`,
          "masks",
          `mask "${mask.id}" uses unknown node "${node}"`,
        );
      }
    }
    for (const slot of isArray(mask.slots) ? mask.slots : []) {
      if (typeof slot === "string" && !slotIds.has(slot)) {
        push(
          "dangling_reference",
          `mask:${mask.id}:slot:${slot}`,
          "masks",
          `mask "${mask.id}" uses unknown slot "${slot}"`,
        );
      }
    }
  }

  const slotOrder = new Map();
  for (const [position, slot] of slots.entries()) {
    if (isPlainObject(slot) && typeof slot.id === "string") slotOrder.set(slot.id, position);
  }
  const clipIds = new Set(
    readCollection(document, ["clips"])
      .filter((clip) => isPlainObject(clip) && typeof clip.id === "string")
      .map((clip) => clip.id),
  );
  const clipMaskIds = new Set();
  const coveredSlot = new Map();
  for (const mask of readCollection(document, ["slot_range_masks"])) {
    if (!isPlainObject(mask) || typeof mask.id !== "string") {
      push(
        "invalid_entry",
        "clip_mask:#malformed",
        "slot_range_masks",
        "slot range mask entry is not an object with an id",
      );
      continue;
    }
    if (clipMaskIds.has(mask.id)) {
      push(
        "duplicate_id",
        `clip_mask:${mask.id}:unique`,
        "slot_range_masks",
        `clip mask id "${mask.id}" is repeated`,
      );
    }
    clipMaskIds.add(mask.id);
    if (typeof mask.bone === "string" && !nodeIds.has(mask.bone)) {
      push(
        "dangling_reference",
        `clip_mask:${mask.id}:bone:${mask.bone}`,
        "slot_range_masks",
        `clip mask "${mask.id}" uses unknown node "${mask.bone}"`,
      );
    }
    const polygon = isArray(mask.polygon) ? mask.polygon : [];
    if (polygon.length < 3) {
      push(
        "invalid_value",
        `clip_mask:${mask.id}:polygon`,
        "slot_range_masks",
        `clip mask "${mask.id}" needs at least three polygon points`,
      );
    }
    const range = isPlainObject(mask.range) ? mask.range : {};
    const first = range.first;
    const last = range.last;
    const firstPosition = typeof first === "string" ? slotOrder.get(first) : undefined;
    const lastPosition = typeof last === "string" ? slotOrder.get(last) : undefined;
    if (typeof first !== "string" || firstPosition === undefined) {
      push(
        "dangling_reference",
        `clip_mask:${mask.id}:range:first:${first}`,
        "slot_range_masks",
        `clip mask "${mask.id}" range starts at unknown slot "${first}"`,
      );
    }
    if (typeof last !== "string" || lastPosition === undefined) {
      push(
        "dangling_reference",
        `clip_mask:${mask.id}:range:last:${last}`,
        "slot_range_masks",
        `clip mask "${mask.id}" range ends at unknown slot "${last}"`,
      );
    }
    if (firstPosition !== undefined && lastPosition !== undefined) {
      if (firstPosition > lastPosition) {
        push(
          "invalid_value",
          `clip_mask:${mask.id}:range:order`,
          "slot_range_masks",
          `clip mask "${mask.id}" range.first follows range.last in slot order`,
        );
      } else {
        for (let position = firstPosition; position <= lastPosition; position += 1) {
          if (coveredSlot.has(position)) {
            push(
              "invalid_value",
              `clip_mask:#range:${position}`,
              "slot_range_masks",
              `clip mask "${mask.id}" overlaps clip mask "${coveredSlot.get(position)}" on slot "${slots[position]?.id}"`,
            );
          } else {
            coveredSlot.set(position, mask.id);
          }
        }
      }
    }
    for (const track of isArray(mask.clip_tracks) ? mask.clip_tracks : []) {
      if (!isPlainObject(track)) continue;
      if (typeof track.clip === "string" && !clipIds.has(track.clip)) {
        push(
          "dangling_reference",
          `clip_mask:${mask.id}:track:${track.clip}`,
          "slot_range_masks",
          `clip mask "${mask.id}" animates unknown clip "${track.clip}"`,
        );
      }
      if (isArray(track.keys) && track.keys.length === 0) {
        push(
          "invalid_value",
          `clip_mask:${mask.id}:track:${track.clip}:keys`,
          "slot_range_masks",
          `clip mask "${mask.id}" has an empty track for clip "${track.clip}"`,
        );
      }
    }
  }

  const constraintIds = new Set(
    readCollection(document, ["constraints"])
      .filter((entry) => isPlainObject(entry) && typeof entry.id === "string")
      .map((entry) => entry.id),
  );
  for (const constraint of readCollection(document, ["constraints"])) {
    if (!isPlainObject(constraint)) continue;
    for (const node of constraintNodeRefs(constraint)) {
      if (!nodeIds.has(node)) {
        push(
          "dangling_reference",
          `constraint:${constraint.id}:node:${node}`,
          "constraints",
          `constraint "${constraint.id}" uses unknown node "${node}"`,
        );
      }
    }
  }

  for (const pose of readCollection(document, ["poses"])) {
    if (!isPlainObject(pose)) continue;
    for (const entry of isArray(pose.nodes) ? pose.nodes : []) {
      if (isPlainObject(entry) && typeof entry.node === "string" && !nodeIds.has(entry.node)) {
        push(
          "dangling_reference",
          `pose:${pose.id}:node:${entry.node}`,
          "poses",
          `pose "${pose.id}" uses unknown node "${entry.node}"`,
        );
      }
    }
  }

  for (const skin of readCollection(document, ["skins"])) {
    if (!isPlainObject(skin)) continue;
    for (const group of isArray(skin.slots) ? skin.slots : []) {
      if (!isPlainObject(group)) continue;
      if (typeof group.slot === "string" && !slotIds.has(group.slot)) {
        push(
          "dangling_reference",
          `skin:${skin.id}:slot:${group.slot}`,
          "skins",
          `skin "${skin.id}" has a group for unknown slot "${group.slot}"`,
        );
      }
    }
  }

  // Live path topology per constraint, so a deformation binding is checked
  // against the curve the document currently authors rather than its keys.
  const pathTopology = new Map();
  for (const constraint of readCollection(document, ["constraints"])) {
    if (!isPlainObject(constraint) || typeof constraint.id !== "string") continue;
    const topology = pathConstraintPoints(constraint);
    if (topology !== null) pathTopology.set(constraint.id, topology);
  }
  const clipSeen = new Set();
  for (const clip of readCollection(document, ["clips"])) {
    if (!isPlainObject(clip) || typeof clip.id !== "string") {
      push("invalid_entry", "clip:#malformed", "clips", "clip entry is not an object with an id");
      continue;
    }
    if (!ID_PATTERN.test(clip.id) || clip.id.length > MAX_ID_LEN) {
      push("invalid_id", `clip:${clip.id}:id`, "clips", `clip id "${clip.id}" is invalid`);
    }
    if (clipSeen.has(clip.id)) {
      push("duplicate_id", `clip:${clip.id}:unique`, "clips", `clip id "${clip.id}" is repeated`);
    }
    clipSeen.add(clip.id);
    const duration = typeof clip.duration_s === "number" ? clip.duration_s : null;
    if (duration === null || !Number.isFinite(duration) || !(duration > 0)) {
      push(
        "invalid_value",
        `clip:${clip.id}:duration`,
        "clips",
        `clip "${clip.id}" duration_s must be a finite number greater than zero`,
      );
    }
    if (clip.mask !== null && clip.mask !== undefined && !maskIds.has(clip.mask)) {
      push(
        "dangling_reference",
        `clip:${clip.id}:mask:${clip.mask}`,
        "clips",
        `clip "${clip.id}" uses unknown mask "${clip.mask}"`,
      );
    }
    const trackNodes = new Set();
    for (const track of isArray(clip.transform_tracks) ? clip.transform_tracks : []) {
      if (!isPlainObject(track)) continue;
      if (typeof track.node === "string") {
        if (!nodeIds.has(track.node)) {
          push(
            "dangling_reference",
            `clip:${clip.id}:transform_track:${track.node}`,
            "clips",
            `clip "${clip.id}" has a transform track for unknown node "${track.node}"`,
          );
        }
        if (trackNodes.has(track.node)) {
          push(
            "duplicate_reference",
            `clip:${clip.id}:transform_track_dup:${track.node}`,
            "clips",
            `clip "${clip.id}" has two transform tracks for node "${track.node}"`,
          );
        }
        trackNodes.add(track.node);
      }
      if (duration !== null) {
        for (const channel of ["translation", "rotation", "scale", "shear"]) {
          const keys = isArray(track[channel]) ? track[channel] : [];
          let previous = null;
          for (const key of keys) {
            if (!isPlainObject(key) || typeof key.time_s !== "number") continue;
            if (key.time_s < 0 || key.time_s > duration) {
              push(
                "invalid_value",
                `clip:${clip.id}:key_time:${track.node}:${channel}:${key.time_s}`,
                "clips",
                `clip "${clip.id}" has a ${channel} key at ${key.time_s}s beyond duration ${duration}s`,
              );
            }
            if (previous !== null && key.time_s <= previous) {
              push(
                "invalid_value",
                `clip:${clip.id}:key_order:${track.node}:${channel}:${key.time_s}`,
                "clips",
                `clip "${clip.id}" ${channel} keys are not strictly increasing`,
              );
            }
            previous = key.time_s;
          }
        }
      }
    }
    for (const [field, kind] of [
      ["attachment_tracks", "attachment"],
      ["draw_order_tracks", "draw order"],
    ]) {
      for (const track of isArray(clip[field]) ? clip[field] : []) {
        if (!isPlainObject(track) || typeof track.slot !== "string") continue;
        if (!slotIds.has(track.slot)) {
          push(
            "dangling_reference",
            `clip:${clip.id}:${field}:${track.slot}`,
            "clips",
            `clip "${clip.id}" has an ${kind} track for unknown slot "${track.slot}"`,
          );
        }
      }
    }
    for (const track of isArray(clip.influence_tracks) ? clip.influence_tracks : []) {
      if (!isPlainObject(track) || typeof track.constraint !== "string") continue;
      if (!constraintIds.has(track.constraint)) {
        push(
          "dangling_reference",
          `clip:${clip.id}:influence_track:${track.constraint}`,
          "clips",
          `clip "${clip.id}" has an influence track for unknown constraint "${track.constraint}"`,
        );
      }
    }
    const pathTrackConstraints = new Set();
    for (const track of isArray(clip.path_tracks) ? clip.path_tracks : []) {
      if (!isPlainObject(track) || typeof track.constraint !== "string") continue;
      if (!constraintIds.has(track.constraint)) {
        push(
          "dangling_reference",
          `clip:${clip.id}:path_track:${track.constraint}`,
          "clips",
          `clip "${clip.id}" has a path track for unknown constraint "${track.constraint}"`,
        );
      }
      if (pathTrackConstraints.has(track.constraint)) {
        push(
          "duplicate_reference",
          `clip:${clip.id}:path_track_dup:${track.constraint}`,
          "clips",
          `clip "${clip.id}" has two path tracks for constraint "${track.constraint}"`,
        );
      }
      pathTrackConstraints.add(track.constraint);
      const channels = ["start", "spacing"];
      const deform = isPlainObject(track.deform) ? track.deform : null;
      const deformKeys = deform !== null && isArray(deform.keys) ? deform.keys : [];
      const keyed =
        deformKeys.length > 0 ||
        channels.some((channel) => isArray(track[channel]) && track[channel].length > 0);
      if (!keyed) {
        push(
          "invalid_value",
          `clip:${clip.id}:path_track_empty:${track.constraint}`,
          "clips",
          `clip "${clip.id}" has a path track without keys for constraint "${track.constraint}"`,
        );
      }
      for (const channel of channels) {
        let previous = null;
        for (const key of isArray(track[channel]) ? track[channel] : []) {
          if (!isPlainObject(key) || typeof key.time_s !== "number") continue;
          if (duration !== null && (key.time_s < 0 || key.time_s > duration)) {
            push(
              "invalid_value",
              `clip:${clip.id}:path_key_time:${track.constraint}:${channel}:${key.time_s}`,
              "clips",
              `clip "${clip.id}" has a path ${channel} key at ${key.time_s}s beyond duration ${duration}s`,
            );
          }
          if (previous !== null && key.time_s <= previous) {
            push(
              "invalid_value",
              `clip:${clip.id}:path_key_order:${track.constraint}:${channel}:${key.time_s}`,
              "clips",
              `clip "${clip.id}" path ${channel} keys are not strictly increasing`,
            );
          }
          previous = key.time_s;
          if (channel === "spacing" && (!Number.isFinite(key.value) || !(key.value > 0))) {
            push(
              "invalid_value",
              `clip:${clip.id}:path_spacing:${track.constraint}:${key.time_s}`,
              "clips",
              `clip "${clip.id}" path spacing key at ${key.time_s}s must be a finite value greater than zero`,
            );
          }
        }
      if (deform !== null) {
        const authored = pathTopology.get(track.constraint) ?? null;
        const topology = isPlainObject(deform.topology) ? deform.topology : null;
        const prefix = `clip:${clip.id}:path_deform:${track.constraint}`;
        if (authored === null) {
          push(
            "invalid_value",
            `${prefix}:kind`,
            "clips",
            `clip "${clip.id}" deforms a path for constraint "${track.constraint}" that places no chain along a path`,
          );
        } else if (topology === null) {
          push(
            "invalid_value",
            `${prefix}:topology`,
            "clips",
            `clip "${clip.id}" has a deformation block without a topology binding for constraint "${track.constraint}"`,
          );
        } else {
          const bound = isArray(topology.points) ? topology.points : [];
          if ((topology.closed === true) !== authored.closed) {
            push(
              "invalid_value",
              `${prefix}:closed`,
              "clips",
              `clip "${clip.id}" deformation for constraint "${track.constraint}" binds a different closed flag`,
            );
          } else if (bound.length !== authored.points.length) {
            push(
              "invalid_value",
              `${prefix}:points`,
              "clips",
              `clip "${clip.id}" deformation binds ${bound.length} points but the path has ${authored.points.length}`,
            );
          } else {
            for (let index = 0; index < bound.length; index += 1) {
              const point = bound[index];
              const live = authored.points[index];
              if (!isPlainObject(point) || point.x !== live.x || point.y !== live.y) {
                push(
                  "invalid_value",
                  `${prefix}:point:${index}`,
                  "clips",
                  `clip "${clip.id}" deformation point ${index} no longer matches the path for constraint "${track.constraint}"`,
                );
                break;
              }
            }
          }
        }
        if (deformKeys.length === 0) {
          push(
            "invalid_value",
            `${prefix}:empty`,
            "clips",
            `clip "${clip.id}" has a deformation block without keys for constraint "${track.constraint}"`,
          );
        }
        const pointCount = authored === null ? 0 : authored.points.length;
        let previousTime = null;
        for (const key of deformKeys) {
          if (!isPlainObject(key) || typeof key.time_s !== "number") continue;
          if (duration !== null && (key.time_s < 0 || key.time_s > duration)) {
            push(
              "invalid_value",
              `${prefix}:time:${key.time_s}`,
              "clips",
              `clip "${clip.id}" deformation key at ${key.time_s}s is beyond duration ${duration}s`,
            );
          }
          if (previousTime !== null && key.time_s <= previousTime) {
            push(
              "invalid_value",
              `${prefix}:order:${key.time_s}`,
              "clips",
              `clip "${clip.id}" deformation key times are not strictly increasing`,
            );
          }
          previousTime = key.time_s;
          let previousPoint = null;
          for (const entry of isArray(key.offsets) ? key.offsets : []) {
            if (!isPlainObject(entry) || !Number.isInteger(entry.point)) {
              push(
                "invalid_entry",
                `${prefix}:offset:${key.time_s}`,
                "clips",
                `clip "${clip.id}" has a malformed deformation offset at ${key.time_s}s`,
              );
              continue;
            }
            if (entry.point < 0 || entry.point >= pointCount) {
              push(
                "invalid_value",
                `${prefix}:point_index:${key.time_s}:${entry.point}`,
                "clips",
                `clip "${clip.id}" deformation offset at ${key.time_s}s names point ${entry.point} outside the path's ${pointCount} points`,
              );
            }
            if (previousPoint !== null && entry.point <= previousPoint) {
              push(
                "invalid_value",
                `${prefix}:point_order:${key.time_s}:${entry.point}`,
                "clips",
                `clip "${clip.id}" deformation offsets at ${key.time_s}s are not strictly increasing point indices`,
              );
            }
            previousPoint = entry.point;
            const offset = entry.offset;
            if (!isPlainObject(offset) || !Number.isFinite(offset.x) || !Number.isFinite(offset.y)) {
              push(
                "invalid_value",
                `${prefix}:offset_value:${key.time_s}:${entry.point}`,
                "clips",
                `clip "${clip.id}" deformation offset at ${key.time_s}s must be finite`,
              );
            }
          }
        }
      }
      }
    }
    const eventSeen = new Set();
    for (const event of isArray(clip.events) ? clip.events : []) {
      if (!isPlainObject(event) || typeof event.id !== "string") {
        push("invalid_entry", `clip:${clip.id}:event:#malformed`, "clips", `clip "${clip.id}" has a malformed event`);
        continue;
      }
      if (eventSeen.has(event.id)) {
        push(
          "duplicate_id",
          `clip:${clip.id}:event:${event.id}:unique`,
          "clips",
          `clip "${clip.id}" has two events with id "${event.id}"`,
        );
      }
      eventSeen.add(event.id);
      if (duration === null || typeof event.time_s !== "number") continue;
      if (event.time_s < 0 || event.time_s > duration) {
        push(
          "invalid_value",
          `clip:${clip.id}:event:${event.id}:time:${event.time_s}`,
          "clips",
          `clip "${clip.id}" event "${event.id}" at ${event.time_s}s is outside 0..=${duration}s`,
        );
      }
      if (clip.looping === true && event.time_s >= duration) {
        push(
          "invalid_value",
          `clip:${clip.id}:event:${event.id}:looping_time`,
          "clips",
          `clip "${clip.id}" is looping and event "${event.id}" is not before duration_s`,
        );
      }
    }
  }

  return violations;
}

// --- JSON schema fragments for tool integration ----------------------------
//
// These are draft 2020-12 fragments for `tools/list`. The two input schemas are
// complete; the shared `$defs` are exported separately so a server can hoist them
// into one `$defs` block and reference them from both tools.

const TRANSFORM_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["translation", "rotation_rad", "scale"],
  properties: {
    translation: { $ref: "#/$defs/vec2" },
    rotation_rad: { type: "number" },
    scale: { $ref: "#/$defs/vec2" },
    shear: { $ref: "#/$defs/vec2" },
  },
});

const TARGETS_DEFS = Object.freeze({
  vec2: {
    type: "object",
    additionalProperties: false,
    required: ["x", "y"],
    properties: { x: { type: "number" }, y: { type: "number" } },
  },
  transform: TRANSFORM_SCHEMA,
  targetKind: { type: "string", enum: [...SELECT_KINDS] },
  objectKind: {
    type: "string",
    enum: [...OBJECT_KINDS],
  },
  annotationLabel: {
    type: "string",
    minLength: 1,
    maxLength: MAX_ANNOTATION_LABEL_BYTES,
  },
  annotationTarget: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "id"],
    properties: {
      kind: { $ref: "#/$defs/objectKind" },
      id: { $ref: "#/$defs/id" },
      clip: { $ref: "#/$defs/id" },
    },
  },
  annotationLabels: {
    type: "array",
    maxItems: 64,
    uniqueItems: true,
    items: { $ref: "#/$defs/annotationLabel" },
  },
  anchor: {
    type: "object",
    additionalProperties: false,
    required: ["id", "x", "y"],
    properties: {
      id: { $ref: "#/$defs/id" },
      x: { type: "number" },
      y: { type: "number" },
    },
  },
  link: {
    type: "object",
    additionalProperties: false,
    required: ["parent", "child"],
    properties: {
      parent: { $ref: "#/$defs/id" },
      child: { $ref: "#/$defs/id" },
    },
  },
  id: {
    type: "string",
    maxLength: MAX_ID_LEN,
    pattern: "^[A-Za-z_][A-Za-z0-9_.:-]*$",
  },
  // `null` is a meaningful value on several create/update fields (clear the
  // parent, mask or default attachment), so the nullable reference to
  // `animatorId` is declared once and reused instead of repeated inline.
  idOrNull: {
    anyOf: [{ $ref: "#/$defs/id" }, { type: "null" }],
  },
  blendMode: {
    type: "string",
    enum: [...BLEND_MODES],
  },
  // A slot tint is nullable: `null` clears it, so the shared definition
  // carries the null branch and the slot create/update fields reference it.
  tint: {
    anyOf: [
      {
        type: "object",
        additionalProperties: false,
        minProperties: 4,
        properties: {
          r: { type: "number", minimum: 0, maximum: 1 },
          g: { type: "number", minimum: 0, maximum: 1 },
          b: { type: "number", minimum: 0, maximum: 1 },
          a: { type: "number", minimum: 0, maximum: 1 },
        },
      },
      { type: "null" },
    ],
  },
  payload: {
    type: "object",
    propertyNames: { minLength: 1 },
    additionalProperties: { type: "string" },
  },
  nodeCreate: {
    type: "object",
    additionalProperties: false,
    required: ["id"],
    properties: {
      id: { $ref: "#/$defs/id" },
      name: { type: "string" },
      parent: { $ref: "#/$defs/idOrNull" },
      rest: { $ref: "#/$defs/transform" },
      local: { $ref: "#/$defs/transform" },
      length: { anyOf: [{ type: "number" }, { type: "null" }] },
      inherit_rotation: { type: "boolean" },
      inherit_scale: { type: "boolean" },
    },
  },
  nodeFields: {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      name: { type: "string" },
      parent: { $ref: "#/$defs/idOrNull" },
      rest: { $ref: "#/$defs/transform" },
      local: { $ref: "#/$defs/transform" },
      length: { anyOf: [{ type: "number" }, { type: "null" }] },
      inherit_rotation: { type: "boolean" },
      inherit_scale: { type: "boolean" },
    },
  },
  clipCreate: {
    type: "object",
    additionalProperties: false,
    required: ["id"],
    properties: {
      id: { $ref: "#/$defs/id" },
      name: { type: "string" },
      duration_s: { type: "number", exclusiveMinimum: 0 },
      looping: { type: "boolean" },
      mask: { $ref: "#/$defs/idOrNull" },
    },
  },
  clipFields: {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      name: { type: "string" },
      duration_s: { type: "number", exclusiveMinimum: 0 },
      looping: { type: "boolean" },
      mask: { $ref: "#/$defs/idOrNull" },
    },
  },
  // An attachment region is the source-pixel cell the artwork samples; null
  // samples the whole image. Width and height are the schema's u16 bounds.
  region: {
    anyOf: [
      {
        type: "array",
        minItems: 4,
        maxItems: 4,
        items: { type: "integer", minimum: 0, maximum: 65535 },
      },
      { type: "null" },
    ],
  },
  size: {
    type: "object",
    additionalProperties: false,
    required: ["x", "y"],
    properties: {
      x: { type: "number", exclusiveMinimum: 0 },
      y: { type: "number", exclusiveMinimum: 0 },
    },
  },
  pivot: {
    type: "object",
    additionalProperties: false,
    required: ["offset", "rotation_rad"],
    properties: {
      offset: { $ref: "#/$defs/vec2" },
      rotation_rad: { type: "number" },
    },
  },
  attachmentCreate: {
    type: "object",
    additionalProperties: false,
    required: ["slot", "id", "asset", "size"],
    properties: {
      slot: { $ref: "#/$defs/id" },
      id: { $ref: "#/$defs/id" },
      name: { type: "string" },
      asset: { $ref: "#/$defs/id" },
      region: { $ref: "#/$defs/region" },
      pivot: { $ref: "#/$defs/pivot" },
      size: { $ref: "#/$defs/size" },
    },
  },
  attachmentFields: {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      name: { type: "string" },
      region: { $ref: "#/$defs/region" },
      pivot: { $ref: "#/$defs/pivot" },
      size: { $ref: "#/$defs/size" },
      // A slot field moves the record unchanged to another slot of its skin.
      slot: { $ref: "#/$defs/id" },
    },
  },
  slotCreate: {
    type: "object",
    additionalProperties: false,
    required: ["id", "bone", "layer"],
    properties: {
      id: { $ref: "#/$defs/id" },
      name: { type: "string" },
      bone: { $ref: "#/$defs/id" },
      layer: { $ref: "#/$defs/id" },
      default_attachment: { $ref: "#/$defs/idOrNull" },
      draw_order: { type: "integer" },
      blend_mode: { $ref: "#/$defs/blendMode" },
      tint: { $ref: "#/$defs/tint" },
      // The dark end reuses the nullable tint shape: an object sets it and
      // null clears it, restoring the legacy single tint.
      dark_tint: { $ref: "#/$defs/tint" },
    },
  },
  slotFields: {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      name: { type: "string" },
      bone: { $ref: "#/$defs/id" },
      layer: { $ref: "#/$defs/id" },
      default_attachment: { $ref: "#/$defs/idOrNull" },
      draw_order: { type: "integer" },
      blend_mode: { $ref: "#/$defs/blendMode" },
      tint: { $ref: "#/$defs/tint" },
      dark_tint: { $ref: "#/$defs/tint" },
    },
  },
  layerCreate: {
    type: "object",
    additionalProperties: false,
    required: ["id", "name"],
    properties: {
      id: { $ref: "#/$defs/id" },
      name: { type: "string", minLength: 1 },
      visible: { type: "boolean" },
      locked: { type: "boolean" },
      mask: { $ref: "#/$defs/idOrNull" },
    },
  },
  layerFields: {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      name: { type: "string", minLength: 1 },
      visible: { type: "boolean" },
      locked: { type: "boolean" },
      mask: { $ref: "#/$defs/idOrNull" },
    },
  },
  eventCreate: {
    type: "object",
    additionalProperties: false,
    required: ["id", "time_s"],
    properties: {
      id: { $ref: "#/$defs/id" },
      time_s: { type: "number", minimum: 0 },
      payload: { $ref: "#/$defs/payload" },
    },
  },
  eventFields: {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      time_s: { type: "number", minimum: 0 },
      payload: { $ref: "#/$defs/payload" },
    },
  },
  clipMaskCreate: {
    type: "object",
    additionalProperties: false,
    required: ["id", "bone", "polygon", "first", "last"],
    properties: {
      id: { $ref: "#/$defs/id" },
      name: { type: "string" },
      bone: { $ref: "#/$defs/id" },
      polygon: {
        type: "array",
        minItems: 3,
        maxItems: 65536,
        items: { $ref: "#/$defs/vec2" },
      },
      first: { $ref: "#/$defs/id" },
      last: { $ref: "#/$defs/id" },
      invert: { type: "boolean" },
    },
  },
  clipMaskFields: {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      name: { type: "string" },
      bone: { $ref: "#/$defs/id" },
      polygon: {
        type: "array",
        minItems: 3,
        maxItems: 65536,
        items: { $ref: "#/$defs/vec2" },
      },
      first: { $ref: "#/$defs/id" },
      last: { $ref: "#/$defs/id" },
      invert: { type: "boolean" },
    },
  },
});

const CREATE_CASES = [
  {
    title: "create node",
    properties: {
      op: { const: "create" },
      kind: { const: "node" },
      value: { $ref: "#/$defs/nodeCreate" },
    },
  },
  {
    title: "create clip",
    properties: {
      op: { const: "create" },
      kind: { const: "clip" },
      value: { $ref: "#/$defs/clipCreate" },
    },
  },
  {
    title: "create slot",
    properties: {
      op: { const: "create" },
      kind: { const: "slot" },
      value: { $ref: "#/$defs/slotCreate" },
    },
  },
  {
    title: "create layer",
    properties: {
      op: { const: "create" },
      kind: { const: "layer" },
      value: { $ref: "#/$defs/layerCreate" },
    },
  },
  {
    title: "create clip mask",
    properties: {
      op: { const: "create" },
      kind: { const: "clip_mask" },
      value: { $ref: "#/$defs/clipMaskCreate" },
    },
  },
  {
    title: "create attachment",
    properties: {
      op: { const: "create" },
      kind: { const: "attachment" },
      value: { $ref: "#/$defs/attachmentCreate" },
    },
  },
  {
    title: "create clip event",
    required: ["clip"],
    properties: {
      op: { const: "create" },
      kind: { const: "event" },
      clip: { $ref: "#/$defs/id" },
      value: { $ref: "#/$defs/eventCreate" },
    },
  },
];

const SLOT_ORDER_CASES = [
  {
    title: "set slot order",
    required: ["order"],
    properties: {
      op: { const: "set_slot_order" },
      order: {
        type: "array",
        minItems: 1,
        maxItems: 512,
        uniqueItems: true,
        items: { $ref: "#/$defs/id" },
      },
    },
  },
];

const UPDATE_CASES = [
  {
    title: "update node",
    properties: {
      op: { const: "update" },
      kind: { const: "node" },
      id: { $ref: "#/$defs/id" },
      fields: { $ref: "#/$defs/nodeFields" },
    },
  },
  {
    title: "update clip",
    properties: {
      op: { const: "update" },
      kind: { const: "clip" },
      id: { $ref: "#/$defs/id" },
      fields: { $ref: "#/$defs/clipFields" },
    },
  },
  {
    title: "update slot",
    properties: {
      op: { const: "update" },
      kind: { const: "slot" },
      id: { $ref: "#/$defs/id" },
      fields: { $ref: "#/$defs/slotFields" },
    },
  },
  {
    title: "update layer",
    properties: {
      op: { const: "update" },
      kind: { const: "layer" },
      id: { $ref: "#/$defs/id" },
      fields: { $ref: "#/$defs/layerFields" },
    },
  },
  {
    title: "update clip mask",
    properties: {
      op: { const: "update" },
      kind: { const: "clip_mask" },
      id: { $ref: "#/$defs/id" },
      fields: { $ref: "#/$defs/clipMaskFields" },
    },
  },
  {
    title: "update attachment",
    properties: {
      op: { const: "update" },
      kind: { const: "attachment" },
      id: { $ref: "#/$defs/id" },
      fields: { $ref: "#/$defs/attachmentFields" },
    },
  },
  {
    title: "update clip event",
    required: ["clip"],
    properties: {
      op: { const: "update" },
      kind: { const: "event" },
      clip: { $ref: "#/$defs/id" },
      id: { $ref: "#/$defs/id" },
      fields: { $ref: "#/$defs/eventFields" },
    },
  },
];

const DELETE_CASES = ["node", "clip", "slot", "layer", "clip_mask", "event"].map((kind) => ({
  title: `delete ${kind === "clip_mask" ? "clip mask" : kind}`,
  ...(kind === "event" ? { required: ["clip"] } : {}),
  properties: {
    op: { const: "delete" },
    kind: { const: kind },
    id: { $ref: "#/$defs/id" },
    ...(kind === "event" ? { clip: { $ref: "#/$defs/id" } } : {}),
  },
}));

const BUILD_SKELETON_CASES = [
  {
    title: "build skeleton",
    required: ["anchors", "links"],
    properties: {
      op: { const: "build_skeleton" },
      anchors: {
        type: "array",
        minItems: 1,
        maxItems: 256,
        items: { $ref: "#/$defs/anchor" },
      },
      links: {
        type: "array",
        maxItems: 256,
        items: { $ref: "#/$defs/link" },
      },
    },
  },
];
const ANNOTATION_CASES = [
  {
    title: "set object annotation",
    required: ["target"],
    properties: {
      op: { const: "set_annotation" },
      target: { $ref: "#/$defs/annotationTarget" },
      roles: { $ref: "#/$defs/annotationLabels" },
      tags: { $ref: "#/$defs/annotationLabels" },
    },
  },
  {
    title: "remove object annotation",
    required: ["target"],
    properties: {
      op: { const: "remove_annotation" },
      target: { $ref: "#/$defs/annotationTarget" },
    },
  },
];

const toOperation = (entry) => ({
  type: "object",
  title: entry.title,
  additionalProperties: false,
  required: [
    "op",
    ...(entry.properties.kind === undefined ? [] : ["kind"]),
    ...(entry.required ?? []),
  ],
  properties: entry.properties,
});

/** Input schema for `selectTargets`. */
export const SELECT_TARGETS_INPUT_SCHEMA = Object.freeze({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  properties: {
    kinds: {
      type: "array",
      minItems: 1,
      uniqueItems: true,
      items: { $ref: "#/$defs/targetKind" },
    },
    ids: { type: "array", uniqueItems: true, items: { $ref: "#/$defs/id" } },
    clip: { $ref: "#/$defs/id" },
    limit: { type: "integer", minimum: 1, maximum: MAX_TARGET_LIMIT },
    role: { $ref: "#/$defs/annotationLabel" },
    tag: { $ref: "#/$defs/annotationLabel" },
    slot: { $ref: "#/$defs/id" },
    // `slot` narrows the attachment page; `asset` narrows it to one texture.
    asset: { $ref: "#/$defs/id" },
    attachment: { $ref: "#/$defs/id" },
    vertices: {
      type: "array",
      minItems: 1,
      maxItems: MAX_TARGET_LIMIT,
      uniqueItems: true,
      items: { type: "integer", minimum: 0 },
    },
    cursor: {
      oneOf: [
        { type: "integer", minimum: 0 },
        { type: "string", minLength: 1, maxLength: 512 },
      ],
    },
  },
  $defs: TARGETS_DEFS,
});

/** Input schema for `patchTargets`; one atomic `replace_document` payload. */
export const PATCH_TARGETS_INPUT_SCHEMA = Object.freeze({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  required: ["operations"],
  properties: {
    operations: {
      type: "array",
      minItems: 1,
      maxItems: 256,
      items: {
        oneOf: [
          ...CREATE_CASES.map(toOperation),
          ...UPDATE_CASES.map(toOperation),
          ...DELETE_CASES.map(toOperation),
          ...BUILD_SKELETON_CASES.map(toOperation),
          ...ANNOTATION_CASES.map(toOperation),
          ...SLOT_ORDER_CASES.map(toOperation),
          toOperation({
            title: "duplicate clip",
            properties: {
              op: { const: "duplicate" },
              kind: { const: "clip" },
              id: { $ref: "#/$defs/id" },
              newId: { $ref: "#/$defs/id" },
              name: { type: "string" },
            },
          }),
        ],
      },
    },
    base_revision: { type: "integer", minimum: 0 },
  },
  $defs: TARGETS_DEFS,
});

/** Shared `$defs` for a server that hoists fragments into one block. */
export const TARGETS_SCHEMA_FRAGMENTS = Object.freeze({
  kinds: SELECT_KINDS,
  objectKinds: OBJECT_KINDS,
  kindsAliases: TARGET_KIND_ALIASES,
  defaults: Object.freeze({ limit: DEFAULT_TARGET_LIMIT, maxLimit: MAX_TARGET_LIMIT }),
  errors: Object.freeze([
    "invalid_argument",
    "invalid_id",
    "invalid_value",
    "unknown_field",
    "unknown_kind",
    "unsupported_operation",
    "forbidden_key",
    "not_found",
    "duplicate_id",
    "duplicate_layer_id",
    "ambiguous_id",
    "id_rename",
    "dangling_reference",
    "layer_locked",
    "layer_in_use",
    "node_in_use",
    "slot_in_use",
  ]),
  $defs: TARGETS_DEFS,
  selectInput: SELECT_TARGETS_INPUT_SCHEMA,
  patchInput: PATCH_TARGETS_INPUT_SCHEMA,
});

// ---------------------------------------------------------------------------
// MCP tool definitions
//
// The two additive tools the stdio server advertises next to the nine legacy
// standalone names. `server.mjs` composes them from the existing document tools
// (one `animator_inspect` snapshot, then one `animator_apply`
// `replace_document`), so the schema is the only thing they own here: no
// transport, no store access, no protocol revision.
// ---------------------------------------------------------------------------

/**
 * Collect the `$defs` entries reachable from one property block.
 *
 * A tool only ships the definitions it actually references: the helper schemas
 * share one block, while `animator_select` has no use for the operation cases
 * of `animator_patch`. Unused definitions would also fail the structural
 * `tools/list` check, so they are pruned rather than declared.
 *
 * @param {object} properties Schema property block.
 * @param {object} defs Complete `$defs` block.
 * @returns {Set<string>} Reachable definition names.
 */
function reachableDefs(properties, defs) {
  const used = new Set();
  const visit = (value) => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    if (typeof value.$ref === "string" && value.$ref.startsWith("#/$defs/")) {
      const key = value.$ref.slice("#/$defs/".length);
      if (!used.has(key) && Object.hasOwn(defs, key)) {
        used.add(key);
        visit(defs[key]);
      }
    }
    for (const [key, entry] of Object.entries(value)) {
      if (key !== "$ref") visit(entry);
    }
  };
  visit(properties);
  return used;
}

/**
 * Re-key an input schema as a tool schema, in the key order the other
 * `tools.json` entries use. `$schema`/`title` are document-level keywords an
 * MCP `inputSchema` does not carry; `$defs` stays local to the tool and is
 * pruned to the definitions the tool references.
 *
 * @param {{properties: object, required?: string[], $defs: object}} source Helper schema.
 * @param {string[]} required Required argument names.
 * @returns {object} Closed object schema for one `tools/list` entry.
 */
function toolSchema(source, required = []) {
  const properties = {};
  for (const key of Object.keys(source.properties).sort()) properties[key] = source.properties[key];
  const schema = { additionalProperties: false, properties };
  if (required.length > 0) schema.required = [...required].sort();
  schema.type = "object";
  const used = reachableDefs(properties, source.$defs);
  const defs = {};
  for (const key of [...used].sort()) defs[key] = source.$defs[key];
  schema.$defs = defs;
  return schema;
}

/** The revision argument both target tools accept; the value the store must be at. */
const BASE_REVISION_PROPERTY = Object.freeze({ minimum: 0, type: "integer" });

const SELECT_TOOL_SOURCE = Object.freeze({
  properties: {
    ...SELECT_TARGETS_INPUT_SCHEMA.properties,
    base_revision: BASE_REVISION_PROPERTY,
  },
  required: [],
  $defs: TARGETS_DEFS,
});

const PATCH_TOOL_SOURCE = Object.freeze({
  properties: {
    ...PATCH_TARGETS_INPUT_SCHEMA.properties,
    base_revision: BASE_REVISION_PROPERTY,
  },
  required: ["operations", "base_revision"],
  $defs: TARGETS_DEFS,
});

/** Input schema for the `animator_select` tool: the query plus one optional revision. */
export const SELECT_TARGETS_TOOL_INPUT_SCHEMA = Object.freeze(toolSchema(SELECT_TOOL_SOURCE));

/** Input schema for the `animator_patch` tool: the operations and a required revision. */
export const PATCH_TARGETS_TOOL_INPUT_SCHEMA = Object.freeze(
  toolSchema(PATCH_TOOL_SOURCE, ["operations", "base_revision"]),
);

/**
 * The two additive `tools/list` entries, in advertised order.
 *
 * `tests/targets.bindings.test.mjs` asserts `tools.json` carries exactly these
 * definitions, so the JSON copy can never drift from the helper schemas.
 */
export const TARGET_TOOL_DEFINITIONS = Object.freeze([
  Object.freeze({
    name: "animator_select",
    description:
      "Read addressed targets; revision guard.",
    inputSchema: SELECT_TARGETS_TOOL_INPUT_SCHEMA,
  }),
  Object.freeze({
    name: "animator_patch",
    description:
      "Apply targets or build_skeleton atomically.",
    inputSchema: PATCH_TARGETS_TOOL_INPUT_SCHEMA,
  }),
]);
