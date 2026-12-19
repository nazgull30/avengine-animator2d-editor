// Standalone Animator MCP tool handlers over the prebuilt Rust WebAssembly
// adapter.
//
// This module owns the nine document/runtime tools of the Animator MCP server
// and implements them on the shared Rust store, sampler, diagnostics and
// procedural generator compiled into `crates/wasm/pkg`. It performs no network,
// filesystem or shell access of its own and never opens a browser: the only
// input is the tool name plus its arguments, the only output an MCP
// `CallToolResult`.
//
// Every envelope is re-emitted from the Rust JSON text with the exact ordering
// serde_json produces for the corresponding Rust MCP envelope: hand-built
// `json!` envelopes are key-sorted (`serde_json::Map` is a `BTreeMap`), while
// struct envelopes keep their declaration order. Raw number and string tokens
// are copied verbatim, so float formatting stays `ryu`'s and not JavaScript's.
//
// Usage from the protocol layer:
//
//     import { createStandalone } from "./standalone.mjs";
//     const tools = await createStandalone();
//     const result = await tools.call("animator_open", { content });
//     await tools.close();

import { readFile } from "node:fs/promises";

import { compareVariantSamples, diffDocuments, summarizeDocumentDiff, VARIANT_LIMITS } from "./preview.mjs";
import { walkCycleFeedback } from "./generate-feedback.mjs";
import {
  MOTION_KINDS,
  MOTION_STYLES,
  MOTION_TEMPLATES,
  PARAMETRIC_MOTION_FORMAT,
  POSE_PRESETS,
  buildMotion,
  buildPose,
  clipOf,
  resolveRigRoles,
} from "./parametric-motion.mjs";

// Both files are addressed as file URLs, and the glue is imported by URL. A URL
// keeps any space or non-ASCII character in the install path intact: converting
// `URL.pathname` back into a module specifier would percent-encode it again and
// the load would fail in a folder such as "portable build", which is exactly how
// an unpacked portable ZIP may be extracted.
const WASM_JS = new URL("../crates/wasm/pkg/avengine_animator_wasm.js", import.meta.url);
const WASM_BIN = new URL("../crates/wasm/pkg/avengine_animator_wasm_bg.wasm", import.meta.url);

/// Largest integer a JavaScript `number` represents exactly.
const MAX_JS_SAFE_INTEGER = 9_007_199_254_740_991;

/// Bounds on one `animator_rig` request. A preview echoes exactly the requested
/// anchors, links, bindings and constraints, so these lengths keep one reply
/// small and the accepted surface honest.
export const RIG_LIMITS = Object.freeze({
  anchors: 128,
  links: 256,
  slots: 32,
  constraints: 32,
  locked: 128,
  selection: 128,
});

/// The two `animator_rig` operations: read-only plan, or the same plan committed.
const RIG_OPERATIONS = Object.freeze(["preview", "apply"]);

/// Bounds on one `animator_mesh` workflow request. Every list is closed at
/// the same integer space the advertised schema uses, so one call cannot ask
/// the server to walk an unbounded selection.
export const MESH_LIMITS = Object.freeze({
  vertices: 65_536,
  chain: 32,
  bones: 256,
  locks: 256,
  cells: 65_536,
  iterations: 4_294_967_295,
});

/// Numeric slack for a rigid bind's per-vertex budget, matching the editor
/// panel's own comparison so both surfaces refuse the same locked-target
/// cells.
const MESH_RIGID_EPSILON = 1e-9;

/// The six `animator_mesh` workflows. Each one commits at most one revision,
/// so the matching undo restores the whole stage.
const MESH_OPERATIONS = Object.freeze([
  "rigid",
  "contour",
  "paint",
  "correct",
  "normalize",
  "locks",
]);

/// Members every workflow shares, and the extra members one workflow opens.
const MESH_COMMON_FIELDS = Object.freeze(["operation", "base_revision", "slot", "attachment"]);
const MESH_OPERATION_FIELDS = Object.freeze({
  rigid: ["bone"],
  contour: ["alpha", "chain"],
  paint: ["vertices", "bone_influences"],
  correct: ["mode", "vertices", "iterations", "strength", "prune_threshold", "threshold"],
  normalize: ["vertices"],
  locks: ["locks"],
});

/// Standalone tool names, in the order the Rust server advertises them.
export const STANDALONE_TOOL_NAMES = [
  "animator_open",
  "animator_inspect",
  "animator_apply",
  "animator_undo",
  "animator_redo",
  "animator_sample",
  "animator_analyze",
  "animator_export",
  "animator_generate",
  "animator_variants",
];

// ---------------------------------------------------------------------------
// Raw JSON tree
//
// Numbers and strings keep their original text so an envelope re-emitted from a
// Rust value is byte-identical to `serde_json`'s own output.
// ---------------------------------------------------------------------------

function parseTree(text) {
  let index = 0;

  const fail = (reason) => {
    throw new Error(`invalid JSON in wasm envelope: ${reason} at ${index}`);
  };

  const skipWhitespace = () => {
    while (index < text.length) {
      const code = text.charCodeAt(index);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
        index += 1;
      } else {
        break;
      }
    }
  };

  const parseString = () => {
    const start = index;
    index += 1;
    let value = "";
    while (index < text.length) {
      const char = text[index];
      if (char === '"') {
        index += 1;
        return { kind: "string", value, raw: text.slice(start, index) };
      }
      if (char === "\\") {
        const escape = text[index + 1];
        index += 2;
        switch (escape) {
          case '"': value += '"'; break;
          case "\\": value += "\\"; break;
          case "/": value += "/"; break;
          case "b": value += "\b"; break;
          case "f": value += "\f"; break;
          case "n": value += "\n"; break;
          case "r": value += "\r"; break;
          case "t": value += "\t"; break;
          case "u": {
            value += String.fromCharCode(Number.parseInt(text.slice(index, index + 4), 16));
            index += 4;
            break;
          }
          default:
            fail("bad escape");
        }
        continue;
      }
      value += char;
      index += 1;
    }
    return fail("unterminated string");
  };

  const parseValue = () => {
    skipWhitespace();
    const char = text[index];
    if (char === "{") {
      index += 1;
      const entries = [];
      skipWhitespace();
      if (text[index] === "}") {
        index += 1;
        return { kind: "object", entries };
      }
      for (;;) {
        skipWhitespace();
        if (text[index] !== '"') return fail("expected object key");
        const key = parseString();
        skipWhitespace();
        if (text[index] !== ":") return fail("expected ':'");
        index += 1;
        entries.push([key.value, key.raw, parseValue()]);
        skipWhitespace();
        if (text[index] === ",") {
          index += 1;
          continue;
        }
        if (text[index] === "}") {
          index += 1;
          return { kind: "object", entries };
        }
        return fail("expected ',' or '}'");
      }
    }
    if (char === "[") {
      index += 1;
      const items = [];
      skipWhitespace();
      if (text[index] === "]") {
        index += 1;
        return { kind: "array", items };
      }
      for (;;) {
        items.push(parseValue());
        skipWhitespace();
        if (text[index] === ",") {
          index += 1;
          continue;
        }
        if (text[index] === "]") {
          index += 1;
          return { kind: "array", items };
        }
        return fail("expected ',' or ']'");
      }
    }
    if (char === '"') return parseString();
    if (text.startsWith("true", index)) {
      index += 4;
      return { kind: "boolean", value: true };
    }
    if (text.startsWith("false", index)) {
      index += 5;
      return { kind: "boolean", value: false };
    }
    if (text.startsWith("null", index)) {
      index += 4;
      return { kind: "null" };
    }
    const start = index;
    while (index < text.length && "+-0123456789.eE".includes(text[index])) index += 1;
    if (start === index) return fail("unexpected token");
    const raw = text.slice(start, index);
    if (Number.isNaN(Number(raw))) return fail("bad number");
    return { kind: "number", raw };
  };

  const root = parseValue();
  skipWhitespace();
  if (index !== text.length) fail("trailing data");
  return root;
}

/// Object entries sorted by key, the way `serde_json::Map` (a `BTreeMap`)
/// reorders a hand-built `json!` envelope. Recursive.
function sortedTree(node) {
  switch (node.kind) {
    case "object": {
      const entries = node.entries
        .map(([key, raw, value]) => [key, raw, sortedTree(value)])
        .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
      return { kind: "object", entries };
    }
    case "array":
      return { kind: "array", items: node.items.map(sortedTree) };
    default:
      return node;
  }
}

function quoteString(value) {
  let out = '"';
  for (const char of value) {
    const code = char.codePointAt(0);
    if (char === '"') out += '\\"';
    else if (char === "\\") out += "\\\\";
    else if (char === "\b") out += "\\b";
    else if (char === "\f") out += "\\f";
    else if (char === "\n") out += "\\n";
    else if (char === "\r") out += "\\r";
    else if (char === "\t") out += "\\t";
    else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, "0")}`;
    else out += char;
  }
  return `${out}"`;
}

function emitTree(node) {
  switch (node.kind) {
    case "object":
      return `{${node.entries
        .map(([key, raw, value]) => `${raw ?? quoteString(key)}:${emitTree(value)}`)
        .join(",")}}`;
    case "array":
      return `[${node.items.map(emitTree).join(",")}]`;
    case "number":
      return node.raw;
    case "string":
      return node.raw ?? quoteString(node.value);
    case "boolean":
      return node.value ? "true" : "false";
    case "null":
      return "null";
    default:
      throw new Error(`unknown json node ${node.kind}`);
  }
}

const str = (value) => ({ kind: "string", value });
const rawStr = (value) => ({ kind: "string", value, raw: quoteString(value) });
const num = (value) => ({ kind: "number", raw: String(value) });
const bool = (value) => ({ kind: "boolean", value });
const nul = { kind: "null" };
const object = (entries) => ({ kind: "object", entries: entries.map(([key, value]) => [key, quoteString(key), value]) });
const array = (items) => ({ kind: "array", items });

const field = (node, key) => {
  if (node?.kind !== "object") return undefined;
  const entry = node.entries.find(([name]) => name === key);
  return entry ? entry[2] : undefined;
};

const stringValue = (node) => (node?.kind === "string" ? node.value : undefined);
const numberValue = (node) => (node?.kind === "number" ? Number(node.raw) : undefined);
const booleanValue = (node) => (node?.kind === "boolean" ? node.value : undefined);
const itemsOf = (node) => (node?.kind === "array" ? node.items : []);

/// Convert one raw envelope tree into a plain JavaScript value, so a pure
/// helper such as the preview diff can walk it. Prototype keys are written with
/// `Object.defineProperty`, so a document key named `__proto__` stays data.
function plainValue(node) {
  switch (node?.kind) {
    case "object": {
      const out = {};
      for (const [key, , value] of node.entries) {
        Object.defineProperty(out, key, {
          value: plainValue(value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    }
    case "array":
      return node.items.map(plainValue);
    case "string":
      return node.value;
    case "number":
      return Number(node.raw);
    case "boolean":
      return node.value;
    default:
      return null;
  }
}

/// Convert one plain JavaScript value into a raw envelope tree. Counterpart of
/// [`plainValue`] for feedback this module derives itself.
function plainTree(value) {
  if (value === null || value === undefined) return nul;
  if (typeof value === "boolean") return bool(value);
  if (typeof value === "number") return num(value);
  if (Array.isArray(value)) return array(value.map(plainTree));
  if (typeof value === "object") {
    return object(Object.entries(value).map(([key, entry]) => [key, plainTree(entry)]));
  }
  return str(String(value));
}

/// `{ ok, revision }`, the Rust `SuccessResponse` declaration order.
const successEnvelope = (revision) => emitTree(object([["ok", bool(true)], ["revision", num(revision)]]));

/// `{ ok, revision, error }`, the Rust `FailureResponse` declaration order.
function failureEnvelope(revision, error) {
  const entries = [["code", rawStr(error.code)], ["message", rawStr(error.message)]];
  if (error.expected !== undefined && error.expected !== null) entries.push(["expected", num(error.expected)]);
  if (error.actual !== undefined && error.actual !== null) entries.push(["actual", num(error.actual)]);
  if (error.variant !== undefined && error.variant !== null) entries.push(["variant", rawStr(error.variant)]);
  return emitTree(object([["ok", bool(false)], ["revision", num(revision)], ["error", object(entries)]]));
}

/// `{ ok: false, revision, error: <body> }` built by `json!` in the Rust server,
/// therefore key-sorted at every level.
function detailedFailure(revision, body) {
  return emitTree(sortedTree(object([["ok", bool(false)], ["revision", num(revision)], ["error", body]])));
}

const simpleError = (code, message) => ({ code, message });

const NOT_LOADED = () => failureEnvelope(0, simpleError("not_loaded", "no document is loaded"));

const toolText = (text, isError) => ({
  content: [{ type: "text", text }],
  isError,
});

// ---------------------------------------------------------------------------
// serde-compatible argument errors
//
// The Rust server deserialises arguments with `serde_json::from_value` and
// returns `parse_error` envelopes whose message is `parse arguments: {detail}`.
// These helpers reproduce serde's wording for the argument shapes the nine
// tools accept.
// ---------------------------------------------------------------------------

class ArgumentError extends Error {}

const describeJson = (value) => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "sequence";
  switch (typeof value) {
    case "string":
      return `string ${quoteString(value)}`;
    case "number":
      return Number.isInteger(value) ? `integer \`${value}\`` : `floating point \`${value}\``;
    case "boolean":
      return `boolean \`${value}\``;
    case "object":
      return "map";
    default:
      return typeof value;
  }
};

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function requireObject(value, structName) {
  if (!isPlainObject(value)) {
    throw new ArgumentError(`invalid type: ${describeJson(value)}, expected struct ${structName}`);
  }
  return value;
}

function rejectUnknownFields(value, fields) {
  for (const key of Object.keys(value)) {
    if (fields.includes(key)) continue;
    throw unknownFieldError(key, fields);
  }
}

/// Sorted member names of an arguments object.
///
/// The reference server deserialises arguments from a JSON value, whose object
/// members are visited in sorted key order. A surface that reproduces that order
/// reports the same first failure for a request with several invalid members.
function sortedArgKeys(value) {
  return [...Object.keys(value)].sort();
}

/// `unknown field` error for one member, listing the struct's fields in
/// declaration order.
function unknownFieldError(key, fields) {
  const expected =
    fields.length === 1
      ? `\`${fields[0]}\``
      : `one of ${fields.map((name) => `\`${name}\``).join(", ")}`;
  return new ArgumentError(`unknown field \`${key}\`, expected ${expected}`);
}

/// Deep copy with every object's members in sorted key order.
///
/// The reference deserialises every nested request member from a JSON value, so
/// a nested object's members are visited sorted too and the first invalid one in
/// that order is reported. The adapter parses JSON text in the order it is
/// given, so nested members are re-keyed before they reach it.
///
/// Members are created as own data properties (`Object.fromEntries`), never by
/// assignment: a `__proto__` member of a parsed JSON object is an own property
/// and must stay one, otherwise it would be dropped instead of reaching the
/// adapter, which rejects it as an unknown field.
function sortMemberKeys(value) {
  if (Array.isArray(value)) return value.map(sortMemberKeys);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortMemberKeys(value[key])]),
  );
}

function requireField(value, name) {
  if (!Object.hasOwn(value, name)) throw new ArgumentError(`missing field \`${name}\``);
  return value[name];
}

/// A `u32` argument member, with serde's wording. `animator_analyze`'s
/// `sample_count` is a `u32` in the reference argument struct, so its messages
/// say `u32` rather than `u64`.
function expectU32(value) {
  if (typeof value === "number" && Number.isInteger(value)) {
    if (value < 0 || value > 4_294_967_295) {
      throw new ArgumentError(`invalid value: integer \`${value}\`, expected u32`);
    }
    return value;
  }
  throw new ArgumentError(`invalid type: ${describeJson(value)}, expected u32`);
}

function expectU64(value, name) {
  if (typeof value === "number" && Number.isInteger(value)) {
    if (value < 0) throw new ArgumentError(`invalid value: integer \`${value}\`, expected u64`);
    if (value > MAX_JS_SAFE_INTEGER) {
      throw new ArgumentError(`invalid value: integer \`${value}\`, expected u64`);
    }
    return value;
  }
  throw new ArgumentError(`invalid type: ${describeJson(value)}, expected u64`);
}

function expectF64(value) {
  if (typeof value === "number") return value;
  throw new ArgumentError(`invalid type: ${describeJson(value)}, expected f64`);
}

function expectString(value) {
  if (typeof value === "string") return value;
  throw new ArgumentError(`invalid type: ${describeJson(value)}, expected a string`);
}

function expectOptionalId(value) {
  if (value === null || value === undefined) return null;
  return expectString(value);
}

function expectVariant(value, variants) {
  if (typeof value !== "string") {
    // The reference argument enums have data variants, so serde reports
    // `expected string or map` rather than `expected variant identifier`.
    throw new ArgumentError(`invalid type: ${describeJson(value)}, expected string or map`);
  }
  if (variants.includes(value)) return value;
  const expected =
    variants.length === 1
      ? `\`${variants[0]}\``
      : `${variants.slice(0, -1).map((name) => `\`${name}\``).join(", ")} or \`${variants.at(-1)}\``;
  throw new ArgumentError(`unknown variant \`${value}\`, expected ${expected}`);
}

function expectArray(value) {
  if (Array.isArray(value)) return value;
  throw new ArgumentError(`invalid type: ${describeJson(value)}, expected a sequence`);
}

function expectBoolean(value) {
  if (typeof value === "boolean") return value;
  throw new ArgumentError(`invalid type: ${describeJson(value)}, expected a boolean`);
}

// ---------------------------------------------------------------------------
// serde_json string-form parse details
//
// Command and nested-structure errors are produced by the Rust adapter itself,
// so their wording stays serde's. `from_value` reports no byte position, so the
// ` at line N column M` suffix of the adapter's `from_str` message is removed.
// ---------------------------------------------------------------------------

function stripPosition(message) {
  return message.replace(/ at line \d+ column \d+$/, "");
}

function wasmParseDetail(message) {
  return stripPosition(message.replace(/^parse request: /, ""));
}

/// Re-derive the Rust server's `{context}{detail}` prefix for a failed
/// `animator_apply` payload.
function applyCommandContext(entryLabel, command) {
  let context = entryLabel;
  const redactions = [];
  const tags = [
    ["type", isPlainObject(command) ? command.type : undefined],
    [
      "kind",
      isPlainObject(command) && isPlainObject(command.kind) ? command.kind.kind : undefined,
    ],
  ];
  for (const [name, tag] of tags) {
    if (typeof tag !== "string") continue;
    context += ` ${name} \`${shortTag(tag)}\``;
    if ([...tag].length > SHORT_TAG_CHARS) redactions.push(tag);
  }
  return { context: `${context}: `, redactions };
}

const SHORT_TAG_CHARS = 32;

function shortTag(tag) {
  const chars = [...tag];
  const head = chars.slice(0, SHORT_TAG_CHARS).join("");
  return chars.length > SHORT_TAG_CHARS ? `${head}...` : head;
}

// ---------------------------------------------------------------------------
// Document helpers
// ---------------------------------------------------------------------------

function summarizeDocument(document) {
  const skeleton = field(document, "skeleton");
  const nodes = itemsOf(field(skeleton, "nodes"));
  const clips = itemsOf(field(document, "clips"));
  const idOf = (node) => {
    const id = field(node, "id");
    return id?.kind === "string" ? id : str("");
  };
  const countOf = (name) => itemsOf(field(document, name)).length;
  return {
    kind: "object",
    // Already in the sorted order `DocumentSummary` takes as a `json!` value.
    entries: [
      ["schema_version", field(document, "schema_version") ?? num(1)],
      ["name", field(document, "name") ?? str("")],
      ["pixels_per_unit", field(field(document, "units"), "pixels_per_unit") ?? num(1)],
      ["default_skin", field(document, "default_skin") ?? str("")],
      ["node_count", num(nodes.length)],
      ["slot_count", num(countOf("slots"))],
      ["skin_count", num(countOf("skins"))],
      ["clip_count", num(clips.length)],
      ["pose_count", num(countOf("poses"))],
      ["layer_count", num(countOf("layers"))],
      ["mask_count", num(countOf("masks"))],
      ["constraint_count", num(countOf("constraints"))],
      ["node_ids", array(nodes.map(idOf))],
      ["clip_ids", array(clips.map(idOf))],
    ].map(([key, value]) => [key, quoteString(key), value]),
  };
}

// ---------------------------------------------------------------------------
// WASM adapter loading
// ---------------------------------------------------------------------------

let gluePromise = null;

async function loadGlue() {
  if (!gluePromise) {
    gluePromise = (async () => {
      const glue = await import(WASM_JS.href);
      const bytes = await readFile(WASM_BIN);
      glue.initSync({ module: bytes });
      return glue;
    })();
  }
  return gluePromise;
}

/// Create one isolated scratch store on the shared WebAssembly instance.
///
/// A scratch store owns its own revision counter and history, so a caller can
/// parse a document, apply a command to it or retarget into it without touching
/// the store of a tool surface. It is never advertised and never reachable from
/// a tool call: only a composed tool that needs a private parse step uses one,
/// and it must free the handle when it is done. The WebAssembly instance is
/// shared with `createStandalone()`, so the two must never be initialised
/// twice.
///
/// @returns {Promise<object>} Unloaded `Animator` handle.
export async function createScratchAnimator() {
  const glue = await loadGlue();
  return new glue.Animator();
}

/// Create one isolated standalone tool surface.
///
/// The returned object owns exactly one Rust document store: `call(name, args)`
/// returns an MCP `CallToolResult`, and `close()` releases the WebAssembly
/// handle. Envelopes come from the shared Rust store, sampler and generators.
export async function createStandalone() {
  const glue = await loadGlue();
  const animator = new glue.Animator();

  const revision = () => Math.trunc(animator.revision());

  const isLoaded = () => animator.is_loaded();

  /// Ask the adapter to parse one command without mutating anything: a fresh
  /// store is guaranteed to reject the probe's `base_revision` as stale, so only
  /// the parse result is observed.
  const probeCommand = (command) => {
    const probeBaseRevision = revision() + 1;
    const envelope = parseTree(
      animator.apply_command_json(JSON.stringify({ base_revision: probeBaseRevision, command })),
    );
    const error = field(envelope, "error");
    if (!error) return null; // Unreachable for a stale probe base revision.
    if (
      stringValue(field(error, "code")) === "stale_revision" &&
      numberValue(field(error, "expected")) === probeBaseRevision
    ) {
      return null;
    }
    return stringValue(field(error, "message")) ?? "parse request: invalid command";
  };

  const commandFailure = (currentRevision, error) => failureEnvelope(currentRevision, error);

  // --- animator_open -------------------------------------------------------

  function toolOpen(args) {
    const current = revision();
    let parsed;
    try {
      rejectUnknownFields(requireObject(args, "OpenArgs"), ["content"]);
      parsed = { content: expectString(requireField(args, "content")) };
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(commandFailure(current, simpleError("parse_error", `parse arguments: ${error.message}`)), true);
    }

    const trimmed = parsed.content.replace(/^\s+/, "");
    if (trimmed.length === 0) {
      return toolText(
        commandFailure(current, simpleError("parse_error", "JSON parse error: document content is empty")),
        true,
      );
    }
    const isJson = trimmed.startsWith("{");
    const format = isJson ? "json" : "ron";
    const raw = isJson ? animator.load_json(parsed.content) : animator.load_ron(parsed.content);
    const envelope = parseTree(raw);
    if (booleanValue(field(envelope, "ok")) !== true) {
      return toolText(contractFailure(current, field(envelope, "error")), true);
    }
    const document = field(parseTree(animator.snapshot_json()), "document");
    // Checkpoints belong to the loaded document: a successful open starts an
    // empty namespace, so a snapshot can never be restored into another
    // document. A failed open keeps both the store and its checkpoints.
    checkpoints.clear();
    const body = emitTree(
      sortedTree(
        object([
          ["ok", bool(true)],
          ["revision", num(0)],
          ["format", rawStr(format)],
          ["summary", summarizeDocument(document)],
        ]),
      ),
    );
    return toolText(body, false);
  }

  /// Map the adapter's contract failure onto the Rust MCP error body. Validation
  /// messages are re-prefixed with the variant name, matching
  /// `validation_to_command`.
  function contractFailure(current, errorNode) {
    const code = stringValue(field(errorNode, "code")) ?? "parse_error";
    const variant = stringValue(field(errorNode, "variant"));
    const rawMessage = stringValue(field(errorNode, "message")) ?? "";
    if (variant === undefined || variant === null) {
      return failureEnvelope(current, { code, message: rawMessage });
    }
    if (variant === "Serialization") {
      return failureEnvelope(current, { code, message: rawMessage, variant });
    }
    const stripped = rawMessage.replace(/^validation error: /, "");
    return failureEnvelope(current, { code, message: `${variant}: ${stripped}`, variant });
  }

  // --- animator_inspect ----------------------------------------------------

  function toolInspect(args) {
    if (!isLoaded()) return toolText(NOT_LOADED(), true);
    let mode = "summary";
    let node;
    let clip = null;
    let clipProvided = false;
    let timeS;
    let rotationRad;
    let target;
    let suffixes;
    let candidates;
    let sampleCount;
    let maxSlideUnits;
    let hints;
    let maxDistance;
    let tieEpsilon;
    let limit;
    try {
      const object = requireObject(args, "InspectArgs");
      if (Object.hasOwn(object, "mode")) {
        mode = expectVariant(object.mode, [
          "summary",
          "snapshot",
          "order",
          "limits",
          "symmetry",
          "contact_points",
          "rig",
          "contact_windows",
          "landmarks",
        ]);
      }
      // Every mode owns one closed argument set: fields from another mode are
      // rejected instead of silently ignored.
      const fields =
        mode === "limits"
          ? ["mode", "node", "clip", "time_s", "rotation_rad"]
          : mode === "symmetry"
            ? ["mode", "target", "suffixes", "candidates", "limit"]
            : mode === "contact_points"
              ? ["mode", "clip", "time_s"]
              : mode === "rig"
                ? ["mode", "limit"]
                : mode === "contact_windows"
                  ? ["mode", "clip", "sample_count", "max_slide_units", "limit"]
                  : mode === "landmarks"
                    ? ["mode", "hints", "max_distance", "tie_epsilon", "limit"]
                    : ["mode"];
      rejectUnknownFields(object, fields);
      if (mode === "limits") {
        node = expectString(requireField(object, "node"));
        if (Object.hasOwn(object, "clip")) {
          clip = expectOptionalId(object.clip);
          clipProvided = clip !== null;
        }
        if (Object.hasOwn(object, "time_s")) timeS = expectF64(object.time_s);
        if (Object.hasOwn(object, "rotation_rad")) rotationRad = expectF64(object.rotation_rad);
      }
      if (mode === "contact_points") {
        if (Object.hasOwn(object, "clip")) {
          clip = expectOptionalId(object.clip);
          clipProvided = clip !== null;
        }
        if (Object.hasOwn(object, "time_s")) timeS = expectF64(object.time_s);
      }
      if (mode === "symmetry") {
        if (Object.hasOwn(object, "target")) target = object.target;
        if (Object.hasOwn(object, "suffixes")) suffixes = expectArray(object.suffixes);
        if (Object.hasOwn(object, "candidates")) candidates = expectArray(object.candidates);
        if (Object.hasOwn(object, "limit")) limit = expectU32(object.limit);
      }
      if (mode === "rig" && Object.hasOwn(object, "limit")) {
        limit = expectU32(object.limit);
      }
      if (mode === "contact_windows") {
        clip = expectOptionalId(requireField(object, "clip"));
        if (clip === null) {
          throw new ArgumentError("clip must be a non-empty identifier");
        }
        clipProvided = true;
        if (Object.hasOwn(object, "sample_count")) {
          sampleCount = expectU32(object.sample_count);
        }
        if (Object.hasOwn(object, "max_slide_units")) {
          maxSlideUnits = expectF64(object.max_slide_units);
        }
        if (Object.hasOwn(object, "limit")) limit = expectU32(object.limit);
      }
      if (mode === "landmarks") {
        if (Object.hasOwn(object, "hints")) hints = parseLandmarkHints(object.hints);
        if (Object.hasOwn(object, "max_distance")) maxDistance = expectF64(object.max_distance);
        if (Object.hasOwn(object, "tie_epsilon")) tieEpsilon = expectF64(object.tie_epsilon);
        if (Object.hasOwn(object, "limit")) limit = expectU32(object.limit);
      }
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(revision(), simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }
    const current = revision();
    if (mode === "order") {
      // The adapter resolves the sampler's own dependency plan, so the reported
      // pre-pass order cannot drift from the order a sample applies.
      const envelope = parseTree(animator.evaluation_order_json());
      return toolText(emitTree(envelope), booleanValue(field(envelope, "ok")) !== true);
    }
    if (mode === "limits") {
      if (clipProvided !== (timeS !== undefined)) {
        return toolText(
          commandFailure(current, simpleError("invalid_argument", "clip and time_s must be provided together")),
          true,
        );
      }
      // The adapter reads the sampler's own intervals and acceptance predicate,
      // so the reported limits and `accepts` verdicts cannot drift from a sample.
      const request = { node };
      if (clipProvided) request.clip = clip;
      if (timeS !== undefined) request.time_s = timeS;
      if (rotationRad !== undefined) request.rotation_rad = rotationRad;
      const envelope = parseTree(animator.rotation_limits_json(JSON.stringify(request)));
      return toolText(emitTree(envelope), booleanValue(field(envelope, "ok")) !== true);
    }
    if (mode === "rig") {
      // The adapter derives roles, explicit pairs, kinematic chains and
      // unannotated nodes from the validated document in deterministic order.
      const request = {};
      if (limit !== undefined) request.limit = limit;
      const envelope = parseTree(animator.rig_summary_json(JSON.stringify(request)));
      return toolText(emitTree(envelope), booleanValue(field(envelope, "ok")) !== true);
    }
    if (mode === "contact_windows") {
      // Authored foot_lock intervals stay explicit; stationary contact points
      // become inferred windows and entries without evidence stay unsupported.
      const request = { clip };
      if (sampleCount !== undefined) request.sample_count = sampleCount;
      if (maxSlideUnits !== undefined) request.max_slide_units = maxSlideUnits;
      if (limit !== undefined) request.limit = limit;
      const envelope = parseTree(animator.contact_windows_json(JSON.stringify(request)));
      return toolText(emitTree(envelope), booleanValue(field(envelope, "ok")) !== true);
    }
    if (mode === "symmetry") {
      // The adapter owns explicit-pair lookup and inferred-candidate ordering, so
      // ambiguity reporting cannot drift from deterministic `ObjectRef` order.
      const request = {};
      if (target !== undefined) request.target = sortMemberKeys(target);
      if (suffixes !== undefined) request.suffixes = sortMemberKeys(suffixes);
      if (candidates !== undefined) request.candidates = sortMemberKeys(candidates);
      if (limit !== undefined) request.limit = limit;
      const envelope = parseTree(animator.symmetry_json(JSON.stringify(request)));
      const errorNode = booleanValue(field(envelope, "ok")) === true ? null : field(envelope, "error");
      if (
        errorNode !== null &&
        stringValue(field(errorNode, "code")) === "parse_error"
      ) {
        const detail = wasmParseDetail(stringValue(field(errorNode, "message")) ?? "");
        return toolText(
          commandFailure(current, simpleError("parse_error", `parse arguments: ${detail}`)),
          true,
        );
      }
      return toolText(emitTree(envelope), booleanValue(field(envelope, "ok")) !== true);
    }
    if (mode === "landmarks") {
      // The adapter resolves every document slot as one layer and every skeleton
      // node as a landmark in document order, so the same bytes always propose
      // the same answer. The read borrows the document, so it never mutates.
      const request = {};
      if (hints !== undefined) request.hints = hints;
      if (maxDistance !== undefined) request.max_distance = maxDistance;
      if (tieEpsilon !== undefined) request.tie_epsilon = tieEpsilon;
      if (limit !== undefined) request.limit = limit;
      const envelope = parseTree(animator.rig_landmark_proposals_json(JSON.stringify(request)));
      const errorNode = booleanValue(field(envelope, "ok")) === true ? null : field(envelope, "error");
      if (
        errorNode !== null &&
        stringValue(field(errorNode, "code")) === "parse_error"
      ) {
        const detail = wasmParseDetail(stringValue(field(errorNode, "message")) ?? "");
        return toolText(
          commandFailure(current, simpleError("parse_error", `parse arguments: ${detail}`)),
          true,
        );
      }
      return toolText(emitTree(envelope), booleanValue(field(envelope, "ok")) !== true);
    }
    if (mode === "contact_points") {
      if (clipProvided !== (timeS !== undefined)) {
        return toolText(
          commandFailure(current, simpleError("invalid_argument", "clip and time_s must be provided together")),
          true,
        );
      }
      const request = {};
      if (clipProvided) request.clip = clip;
      if (timeS !== undefined) request.time_s = timeS;
      const envelope = parseTree(animator.contact_points_json(JSON.stringify(request)));
      return toolText(emitTree(envelope), booleanValue(field(envelope, "ok")) !== true);
    }
    if (mode === "snapshot") {
      const document = field(parseTree(animator.snapshot_json()), "document");
      const body = emitTree(
        sortedTree(object([["ok", bool(true)], ["revision", num(current)], ["document", document]])),
      );
      return toolText(body, false);
    }
    const document = field(parseTree(animator.snapshot_json()), "document");
    const body = emitTree(
      sortedTree(
        object([["ok", bool(true)], ["revision", num(current)], ["summary", summarizeDocument(document)]]),
      ),
    );
    return toolText(body, false);
  }

  // --- animator_apply ------------------------------------------------------

  // Members of the optional `sample` comparison request, and their bounds: the
  // same shape `animator_sample` accepts, minus the per-call time, bounded so a
  // proposal comparison stays one small answer.
  const VARIANT_SAMPLE_FIELDS = ["clip", "nodes", "pose", "skin", "times_s"];
  const VARIANT_MAX_TIMES = VARIANT_LIMITS.max_times;
  const VARIANT_MAX_NODES = VARIANT_LIMITS.max_nodes;

  /// Most explicit assignments one `mode: "landmarks"` read accepts, matching
  /// the limit bound the adapter applies to each returned list.
  const LANDMARK_MAX_HINTS = 256;

  /// Parse the two proposed batches of `animator_apply { variants }`.
  function parseVariantBatches(value) {
    const batches = expectArray(value);
    if (batches.length !== 2) {
      throw new ArgumentError(`invalid length ${batches.length}, expected a sequence of two batches`);
    }
    return batches.map((batch) => {
      const commands = expectArray(batch);
      if (commands.length === 0) throw new ArgumentError("a variant batch needs at least one command");
      return commands;
    });
  }

  /// Parse the sampling request a variant comparison needs.
  function parseVariantSample(value) {
    const object = requireObject(value, "VariantSampleArgs");
    rejectUnknownFields(object, VARIANT_SAMPLE_FIELDS);
    const times = expectArray(requireField(object, "times_s"));
    if (times.length === 0) throw new ArgumentError("times_s must not be empty");
    if (times.length > VARIANT_MAX_TIMES) {
      throw new ArgumentError(`times_s must have at most ${VARIANT_MAX_TIMES} entries`);
    }
    const times_s = times.map((time) => {
      const value = expectF64(time);
      if (!Number.isFinite(value)) throw new ArgumentError(`invalid value: ${value}, expected a finite time_s`);
      return value;
    });
    let nodes = null;
    if (Object.hasOwn(object, "nodes") && object.nodes !== null) {
      const listed = expectArray(object.nodes).map(expectString);
      if (listed.length > VARIANT_MAX_NODES) {
        throw new ArgumentError(`nodes must have at most ${VARIANT_MAX_NODES} entries`);
      }
      nodes = listed;
    }
    return {
      clip: Object.hasOwn(object, "clip") ? expectOptionalId(object.clip) : null,
      pose: Object.hasOwn(object, "pose") ? expectOptionalId(object.pose) : null,
      skin: expectString(requireField(object, "skin")),
      times_s,
      nodes,
    };
  }

  /// One explicit layer-to-landmark assignment from `animator_inspect
  /// { mode: "landmarks" }`; bounded so one request stays one small answer.
  function parseLandmarkHints(value) {
    const listed = expectArray(value);
    if (listed.length > LANDMARK_MAX_HINTS) {
      throw new ArgumentError(`hints must have at most ${LANDMARK_MAX_HINTS} entries`);
    }
    return listed.map((entry) => {
      const hint = sortMemberKeys(requireObject(entry, "LandmarkHintArgs"));
      rejectUnknownFields(hint, ["layer", "landmark"]);
      return {
        layer: expectString(requireField(hint, "layer")),
        landmark: expectString(requireField(hint, "landmark")),
      };
    });
  }

  function toolApply(args) {
    if (!isLoaded()) return toolText(NOT_LOADED(), true);
    let baseRevision;
    let command;
    let commands;
    let preview = false;
    let variants;
    let sample;
    try {
      rejectUnknownFields(requireObject(args, "ApplyArgs"), [
        "base_revision",
        "command",
        "commands",
        "preview",
        "sample",
        "variants",
      ]);
      baseRevision = expectU64(requireField(args, "base_revision"));
      command = Object.hasOwn(args, "command") && args.command !== null ? args.command : undefined;
      commands = Object.hasOwn(args, "commands") && args.commands !== null ? expectArray(args.commands) : undefined;
      preview = Object.hasOwn(args, "preview") && args.preview !== null ? expectBoolean(args.preview) : false;
      variants =
        Object.hasOwn(args, "variants") && args.variants !== null
          ? parseVariantBatches(args.variants)
          : undefined;
      sample =
        Object.hasOwn(args, "sample") && args.sample !== null ? parseVariantSample(args.sample) : undefined;
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(revision(), simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }

    if (command !== undefined && commands !== undefined) {
      const reported = revision();
      return toolText(
        commandFailure(reported, simpleError("invalid_argument", "provide either command or commands, not both")),
        true,
      );
    }
    if (command === undefined && commands === undefined && variants === undefined) {
      // A stray `sample` reports its own reason before the missing batch.
      return toolText(
        commandFailure(
          revision(),
          simpleError(
            "invalid_argument",
            sample === undefined ? "command or commands is required" : "sample is only valid with variants",
          ),
        ),
        true,
      );
    }
    if (variants !== undefined) {
      const reported = revision();
      if (command !== undefined || commands !== undefined) {
        return toolText(
          commandFailure(reported, simpleError("invalid_argument", "provide either command, commands or variants, not both")),
          true,
        );
      }
      if (!preview) {
        return toolText(
          commandFailure(reported, simpleError("invalid_argument", "variants requires preview: true")),
          true,
        );
      }
      if (sample === undefined) {
        return toolText(
          commandFailure(reported, simpleError("invalid_argument", "variants requires a sample request")),
          true,
        );
      }
    } else if (sample !== undefined) {
      return toolText(
        commandFailure(revision(), simpleError("invalid_argument", "sample is only valid with variants")),
        true,
      );
    }

    // Validate the payload with the Rust deserializer, naming the first failing
    // entry the way the Rust server does.
    const entries =
      variants !== undefined
        ? variants.flatMap((batch, batchIndex) =>
            batch.map((value, index) => [`variants[${batchIndex}].commands[${index}]`, value]),
          )
        : command !== undefined
          ? [["command", command]]
          : commands.map((value, index) => [`commands[${index}]`, value]);
    for (const [label, entry] of entries) {
      const parseMessage = probeCommand(entry);
      if (parseMessage === null) continue;
      const { context, redactions } = applyCommandContext(label, entry);
      let detail = wasmParseDetail(parseMessage);
      for (const tag of redactions) detail = detail.split(tag).join(`${shortTag(tag)}...`);
      const message = boundedMessage(`parse arguments: ${context}${detail}`);
      return toolText(commandFailure(revision(), simpleError("parse_error", message)), true);
    }

    if (variants !== undefined) return previewVariants(baseRevision, variants, sample);

    const payload = {
      base_revision: baseRevision,
      command: command !== undefined ? command : { type: "batch", commands },
    };
    if (preview) return previewApply(baseRevision, payload.command);
    const envelope = parseTree(animator.apply_command_json(JSON.stringify(payload)));
    return toolText(emitTree(envelope), booleanValue(field(envelope, "ok")) !== true);
  }

  /// Apply a proposed command or batch to a throwaway copy of the document and
  /// describe the difference.
  ///
  /// The copy is a second WebAssembly store loaded from the live snapshot, so the
  /// proposal runs through the same Rust deserializer, revision check and atomic
  /// batch commit as a real write. The live store is only read: the document, the
  /// revision and both history stacks stay exactly where they were, which is what
  /// makes a preview safe to run while someone is editing. A refusal is the
  /// store's own failure envelope with the live revision, so a preview of an
  /// invalid or stale payload reads exactly like the commit it stands in for.
  function previewApply(baseRevision, proposed) {
    const current = revision();
    if (baseRevision !== current) {
      return toolText(
        failureEnvelope(current, {
          code: "stale_revision",
          message: `base_revision ${baseRevision} does not match current revision ${current}`,
          expected: baseRevision,
          actual: current,
        }),
        true,
      );
    }
    const liveDocument = field(parseTree(animator.snapshot_json()), "document");
    const shadow = new glue.Animator();
    try {
      const loaded = parseTree(shadow.load_json(emitTree(liveDocument)));
      if (booleanValue(field(loaded, "ok")) !== true) {
        return toolText(
          failureEnvelope(
            current,
            simpleError("invalid_document", "the live document could not be copied for preview"),
          ),
          true,
        );
      }
      // Compare the copy with itself rather than with the live snapshot, so a
      // load-time normalisation is never reported as a proposed change. Both
      // sides are key-sorted first, because `animator_inspect` canonicalises the
      // document it reports while the adapter's own text keeps insertion order.
      const baseline = field(sortedTree(parseTree(shadow.snapshot_json())), "document");
      const shadowRevision = Math.trunc(shadow.revision());
      const applied = parseTree(
        shadow.apply_command_json(
          JSON.stringify({ base_revision: shadowRevision, command: proposed }),
        ),
      );
      if (booleanValue(field(applied, "ok")) !== true) {
        // The store's own error body, so the refusal reads like the commit's.
        const error =
          field(applied, "error") ??
          object([
            ["code", rawStr("parse_error")],
            ["message", rawStr("the proposed command was refused")],
          ]);
        return toolText(
          emitTree(object([["ok", bool(false)], ["revision", num(current)], ["error", error]])),
          true,
        );
      }
      // The revision a matching commit would leave behind: the copy started at a
      // revision of its own, so only the advance it reports is portable.
      const appliedRevision = numberValue(field(applied, "revision"));
      const nextRevision =
        appliedRevision === undefined ? current : current + (appliedRevision - shadowRevision);
      const after = field(sortedTree(parseTree(shadow.snapshot_json())), "document");
      const diff = diffDocuments(plainValue(baseline), plainValue(after));
      // The bounded change list plus the compact summary over it: a caller reads
      // the changed channels and clip time ranges without the entries, and each
      // summary entry names the changes-list positions that produced it.
      const summary = summarizeDocumentDiff(diff);
      return toolText(
        emitTree(
          sortedTree(
            object([
              ["ok", bool(true)],
              ["revision", num(current)],
              ["next_revision", num(nextRevision)],
              ["preview", bool(true)],
              ["change_count", num(diff.change_count)],
              ["truncated", bool(summary.truncated)],
              ["changed_node_ids", array(summary.changed_node_ids.map((id) => str(id)))],
              ["clips", array(summary.clips.map(compareClipTree()))],
              ["changes", array(diff.changes.map(changeTree))],
            ]),
          ),
        ),
        false,
      );

    } finally {
      shadow.free();
    }
  }

  /// Sample one store at every requested time.
  ///
  /// Returns the plain sample values, or the store's own error body for the
  /// first time the sampler refuses, so a comparison failure reads like the
  /// `animator_sample` call it stands in for.
  function sampleAtTimes(store, request) {
    const samples = [];
    for (const time of request.times_s) {
      const envelope = parseTree(
        store.sample_json(
          JSON.stringify({ clip: request.clip, pose: request.pose, skin: request.skin, time_s: time }),
        ),
      );
      if (booleanValue(field(envelope, "ok")) !== true) {
        const error =
          field(envelope, "error") ??
          object([
            ["code", rawStr("invalid_argument")],
            ["message", rawStr("the sample request was refused")],
          ]);
        return { error };
      }
      samples.push(plainValue(field(envelope, "sample")));
    }
    return { samples };
  }

  /// Apply two proposed batches to two independent copies of the live document
  /// and compare the poses both copies sample at the requested times.
  ///
  /// The copies are separate WebAssembly stores loaded from the live snapshot,
  /// so each batch runs through the same Rust deserializer, revision check and
  /// atomic batch commit as a real write while the live document, its revision
  /// and both history stacks stay exactly where they were. A third copy samples
  /// the original animation, so the answer compares real sampler output rather
  /// than the commands that produced it: unchanged channels cost nothing and an
  /// edited ancestor surfaces as a moved world on its children. A refusal from
  /// either batch names the variant and carries the store's own error body, so
  /// the preview fails exactly where the commit would.
  function previewVariants(baseRevision, variants, request) {
    const current = revision();
    if (baseRevision !== current) {
      return toolText(
        failureEnvelope(current, {
          code: "stale_revision",
          message: `base_revision ${baseRevision} does not match current revision ${current}`,
          expected: baseRevision,
          actual: current,
        }),
        true,
      );
    }
    // The copy is loaded from the same document text every time, so both
    // proposals start from one original animation.
    const liveBody = emitTree(field(parseTree(animator.snapshot_json()), "document"));
    const stores = [];
    try {
      const open = () => {
        const store = new glue.Animator();
        stores.push(store);
        const loaded = parseTree(store.load_json(liveBody));
        if (booleanValue(field(loaded, "ok")) !== true) return null;
        return store;
      };
      const baselineStore = open();
      if (baselineStore === null) {
        return toolText(
          failureEnvelope(
            current,
            simpleError("invalid_document", "the live document could not be copied for preview"),
          ),
          true,
        );
      }
      // Compare both copies with the copy rather than with the live snapshot, so
      // a load-time normalisation is never reported as a proposed change.
      const baseline = field(sortedTree(parseTree(baselineStore.snapshot_json())), "document");
      const original = sampleAtTimes(baselineStore, request);
      if (original.error !== undefined) {
        return toolText(failureEnvelope(current, original.error), true);
      }
      if (request.nodes !== null) {
        const available = new Set((original.samples[0].nodes ?? []).map((node) => node.id));
        for (const node of request.nodes) {
          if (available.has(node)) continue;
          return toolText(
            commandFailure(current, { code: "unknown_id", message: `unknown node ${node}` }),
            true,
          );
        }
      }

      const results = [];
      const sampled = [];
      for (let index = 0; index < variants.length; index += 1) {
        const store = open();
        if (store === null) {
          return toolText(
            failureEnvelope(
              current,
              simpleError("invalid_document", "the live document could not be copied for preview"),
            ),
            true,
          );
        }
        const shadowRevision = Math.trunc(store.revision());
        const applied = parseTree(
          store.apply_command_json(
            JSON.stringify({
              base_revision: shadowRevision,
              command: { type: "batch", commands: variants[index] },
            }),
          ),
        );
        if (booleanValue(field(applied, "ok")) !== true) {
          return toolText(variantFailure(current, index, applied), true);
        }
        const appliedRevision = numberValue(field(applied, "revision"));
        const nextRevision =
          appliedRevision === undefined ? current : current + (appliedRevision - shadowRevision);
        const after = field(sortedTree(parseTree(store.snapshot_json())), "document");
        const diff = diffDocuments(plainValue(baseline), plainValue(after));
        const samples = sampleAtTimes(store, request);
        if (samples.error !== undefined) {
          return toolText(
            emitTree(
              object([
                ["ok", bool(false)],
                ["revision", num(current)],
                ["variant", num(index)],
                ["error", samples.error],
              ]),
            ),
            true,
          );
        }
        results.push({ index, nextRevision, diff, summary: summarizeDocumentDiff(diff) });
        sampled.push(samples.samples);
      }

      const compared = compareVariantSamples(original.samples, sampled[0], sampled[1], {
        requested: request.times_s,
        nodes: request.nodes,
      });
      const variantTrees = results.map((result) =>
        object([
          ["index", num(result.index)],
          ["next_revision", num(result.nextRevision)],
          ["change_count", num(result.diff.change_count)],
          ["truncated", bool(result.summary.truncated)],
          ["changed_node_ids", array(result.summary.changed_node_ids.map((id) => str(id)))],
          ["clips", array(result.summary.clips.map(compareClipTree()))],
        ]),
      );
      const sampleTree = object([
        ["clip", request.clip === null ? { kind: "null" } : str(request.clip)],
        ["pose", request.pose === null ? { kind: "null" } : str(request.pose)],
        ["skin", str(request.skin)],
        ["times_s", array(request.times_s.map((time) => num(time)))],
        ["times", array(compared.times.map(sampleTimeTree))],
        ["difference_count", num(compared.difference_count)],
        ["truncated", bool(compared.truncated)],
      ]);
      return toolText(
        emitTree(
          sortedTree(
            object([
              ["ok", bool(true)],
              ["revision", num(current)],
              ["preview", bool(true)],
              ["variants", array(variantTrees)],
              ["sample", sampleTree],
            ]),
          ),
        ),
        false,
      );
    } finally {
      for (const store of stores) store.free();
    }
  }

  /// The refusal of one proposed batch: the store's own error body plus the
  /// variant that produced it, at the unchanged live revision.
  function variantFailure(current, index, applied) {
    const error =
      field(applied, "error") ??
      object([
        ["code", rawStr("parse_error")],
        ["message", rawStr("the proposed command was refused")],
      ]);
    return emitTree(
      object([
        ["ok", bool(false)],
        ["revision", num(current)],
        ["variant", num(index)],
        ["error", error],
      ]),
    );
  }

  /// Convert one plain compared value into an envelope leaf.
  function valueTree(value) {
    if (value === null || value === undefined) return { kind: "null" };
    if (typeof value === "boolean") return bool(value);
    if (typeof value === "number") return num(value);
    return str(String(value));
  }

  /// One compared field: what the original sampled and what each variant did.
  function fieldTree(entry) {
    return object([
      ["field", str(entry.field)],
      ["original", valueTree(entry.original)],
      ["first", valueTree(entry.first)],
      ["second", valueTree(entry.second)],
    ]);
  }

  /// One compared node: the differing local channels and whether its world moved.
  function sampleNodeTree(node) {
    return object([
      ["node", str(node.node)],
      ["world_changed", bool(node.world_changed)],
      ["fields", array(node.fields.map(fieldTree))],
    ]);
  }

  /// One compared slot: the differing effective state fields.
  function sampleSlotTree(slot) {
    return object([["slot", str(slot.slot)], ["fields", array(slot.fields.map(fieldTree))]]);
  }

  /// One compared sample time.
  function sampleTimeTree(time) {
    return object([
      ["time_s", time.time_s === null ? { kind: "null" } : num(time.time_s)],
      ["difference_count", num(time.difference_count)],
      ["truncated", bool(time.truncated)],
      ["nodes", array(time.nodes.map(sampleNodeTree))],
      ["slots", array(time.slots.map(sampleSlotTree))],
    ]);
  }

  /// One `changes` entry: a JSON Pointer into the document, the kind of change,
  /// and the bounded JSON text of each side.
  function changeTree(change) {
    const entries = [];
    if (change.before !== undefined) entries.push(["before", str(change.before)]);
    if (change.after !== undefined) entries.push(["after", str(change.after)]);
    entries.push(["change", str(change.change)]);
    if (change.detail !== undefined) entries.push(["detail", str(change.detail)]);
    entries.push(["path", str(change.path)]);
    return object(entries);
  }


  /// One `clips` entry in a comparison: the affected clip, its changed time
  /// span (null when only an untimed whole track changed), the bounded channels
  /// and node ids that changed inside it, and the positions in the bounded
  /// change list that produced the entry.
  function compareClipTree() {
    return (clip) =>
      object([
        ["clip", str(clip.clip)],
        ["first_time_s", clip.first_time_s === null ? { kind: "null" } : num(clip.first_time_s)],
        ["last_time_s", clip.last_time_s === null ? { kind: "null" } : num(clip.last_time_s)],
        ["change_count", num(clip.change_count)],
        ["channels", array(clip.channels.map((channel) => str(channel)))],
        ["node_ids", array(clip.node_ids.map((id) => str(id)))],
        ["detail", array(clip.detail.map((index) => num(index)))],
      ]);
  }

  const BOUNDED_MESSAGE_CHARS = 512;

  function boundedMessage(message) {
    const chars = [...message];
    if (chars.length <= BOUNDED_MESSAGE_CHARS) return message;
    return `${chars.slice(0, BOUNDED_MESSAGE_CHARS).join("")}...`;
  }

  // --- animator_undo / animator_redo --------------------------------------

  function historyTool(args, operation) {
    if (!isLoaded()) return toolText(NOT_LOADED(), true);
    let baseRevision;
    try {
      rejectUnknownFields(requireObject(args, "RevisionArgs"), ["base_revision"]);
      baseRevision = expectU64(requireField(args, "base_revision"));
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(revision(), simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }
    const envelope = parseTree(operation(baseRevision));
    return toolText(emitTree(envelope), booleanValue(field(envelope, "ok")) !== true);
  }

  const toolUndo = (args) => historyTool(args, (base) => animator.undo(base));
  const toolRedo = (args) => historyTool(args, (base) => animator.redo(base));

  // --- animator_sample -----------------------------------------------------

  // --- animator_sample -----------------------------------------------------

  // Sample argument members in the order the reference struct declares them;
  // present members are validated in sorted key order, missing members in this
  // order.
  const SAMPLE_ARG_FIELDS = ["clip", "pose", "skin", "time_s", "nodes"];

  function toolSample(args) {
    if (!isLoaded()) return toolText(NOT_LOADED(), true);
    const parsed = { clip: null, pose: null, skin: undefined, time_s: undefined, nodes: null };
    try {
      const object = requireObject(args, "SampleArgs");
      for (const key of sortedArgKeys(object)) {
        if (!SAMPLE_ARG_FIELDS.includes(key)) throw unknownFieldError(key, SAMPLE_ARG_FIELDS);
        if (key === "clip") {
          parsed.clip = expectOptionalId(object.clip);
        } else if (key === "nodes") {
          parsed.nodes =
            object.nodes === null ? null : expectArray(object.nodes).map(expectString);
        } else if (key === "pose") {
          parsed.pose = expectOptionalId(object.pose);
        } else if (key === "skin") {
          parsed.skin = expectString(object.skin);
        } else if (key === "time_s") {
          parsed.time_s = expectF64(object.time_s);
        }
      }
      // A missing member is only reported once every present member parsed.
      requireField(object, "skin");
      requireField(object, "time_s");
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(revision(), simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }

    const current = revision();
    const request = {
      clip: parsed.clip,
      pose: parsed.pose,
      skin: parsed.skin,
      time_s: parsed.time_s,
    };
    const envelope = parseTree(animator.sample_json(JSON.stringify(request)));
    if (booleanValue(field(envelope, "ok")) !== true) {
      return toolText(
        detailedFailure(current, sortedTree(field(envelope, "error"))),
        true,
      );
    }
    let sample = field(envelope, "sample");
    if (parsed.nodes !== null) {
      const nodes = itemsOf(field(sample, "nodes"));
      const available = new Set(nodes.map((node) => stringValue(field(node, "id"))));
      for (const node of parsed.nodes) {
        if (available.has(node)) continue;
        return toolText(
          commandFailure(current, {
            code: "unknown_id",
            message: `unknown node ${node}`,
          }),
          true,
        );
      }
      const selected = new Set(parsed.nodes);
      sample = {
        kind: "object",
        entries: sample.entries.map(([key, raw, value]) =>
          key === "nodes"
            ? [key, raw, { kind: "array", items: nodes.filter((node) => selected.has(stringValue(field(node, "id")))) }]
            : [key, raw, value],
        ),
      };
    }
    const body = emitTree(
      sortedTree(object([["ok", bool(true)], ["revision", num(current)], ["sample", sample]])),
    );
    return toolText(body, false);
  }

  // --- animator_analyze ----------------------------------------------------

  function analyzeSummary(report) {
    const nodes = itemsOf(field(report, "nodes"));
    const contacts = itemsOf(field(report, "contacts"));
    const limits = itemsOf(field(report, "joint_limits"));
    const issues = itemsOf(field(report, "issues"));

    const peak = (items, name) => {
      let best;
      for (const item of items) {
        const value = numberValue(field(item, name));
        const bestValue = best === undefined ? undefined : numberValue(field(best, name));
        if (best === undefined || value > bestValue) best = item;
      }
      return best;
    };

    const velocityPeak = peak(nodes, "velocity_peak_units_per_s");
    const accelerationPeak = peak(nodes, "acceleration_peak_units_per_s2");
    const jerkPeak = peak(nodes, "jerk_peak_units_per_s3");
    const turnField = (node, name) => {
      const turn = field(node, "path_turn");
      if (turn === undefined || turn.kind === "null") return 0;
      return numberValue(field(turn, name)) ?? 0;
    };
    let pathTurnPeak;
    for (const node of nodes) {
      if (pathTurnPeak === undefined || turnField(node, "max_turn_rad") > turnField(pathTurnPeak, "max_turn_rad")) {
        pathTurnPeak = node;
      }
    }
    let maxLoopGap;
    for (const node of nodes) {
      const gap = field(node, "loop_gap");
      if (!gap || gap.kind === "null") continue;
      const value = numberValue(field(gap, "world_translation_units"));
      const bestValue = maxLoopGap === undefined ? undefined : numberValue(field(field(maxLoopGap, "loop_gap"), "world_translation_units"));
      if (maxLoopGap === undefined || value > bestValue) maxLoopGap = node;
    }
    const maxContactSlide = peak(contacts, "max_slide_units");
    const maxJointDeviation = peak(limits, "max_deviation_rad");
    const loopGapCount = nodes.filter((node) => {
      const gap = field(node, "loop_gap");
      return gap !== undefined && gap.kind !== "null";
    }).length;
    const contactExceededCount = contacts.filter((contact) => booleanValue(field(contact, "exceeds_tolerance")) === true).length;
    const jointLimitViolatedCount = limits.filter((limit) => booleanValue(field(limit, "violated")) === true).length;
    const issueErrorCount = issues.filter((issue) => stringValue(field(issue, "severity")) === "error").length;

    const entries = [
      ["clip", field(report, "clip") ?? str("")],
      ["looping", field(report, "looping") ?? bool(false)],
      ["duration_s", field(report, "duration_s") ?? num(0)],
      ["sample_count", field(report, "sample_count") ?? num(0)],
      ["sample_dt_s", field(report, "sample_dt_s") ?? num(0)],
      ["samples_evaluated", field(report, "samples_evaluated") ?? num(0)],
      ["node_count", num(nodes.length)],
      [
        "velocity_peak",
        velocityPeak === undefined
          ? nul
          : object([
              ["node", field(velocityPeak, "node") ?? str("")],
              ["units_per_s", field(velocityPeak, "velocity_peak_units_per_s") ?? num(0)],
              ["time_s", field(velocityPeak, "velocity_peak_time_s") ?? num(0)],
            ]),
      ],
      [
        "acceleration_peak",
        accelerationPeak === undefined
          ? nul
          : object([
              ["node", field(accelerationPeak, "node") ?? str("")],
              ["units_per_s2", field(accelerationPeak, "acceleration_peak_units_per_s2") ?? num(0)],
              ["time_s", field(accelerationPeak, "acceleration_peak_time_s") ?? num(0)],
            ]),
      ],
      [
        "jerk_peak",
        jerkPeak === undefined
          ? nul
          : object([
              ["node", field(jerkPeak, "node") ?? str("")],
              ["units_per_s3", field(jerkPeak, "jerk_peak_units_per_s3") ?? num(0)],
              ["time_s", field(jerkPeak, "jerk_peak_time_s") ?? num(0)],
            ]),
      ],
      [
        "path_turn_peak",
        pathTurnPeak === undefined
          ? nul
          : object([
              ["node", field(pathTurnPeak, "node") ?? str("")],
              ["max_turn_rad", num(turnField(pathTurnPeak, "max_turn_rad"))],
              ["time_s", num(turnField(pathTurnPeak, "max_turn_time_s"))],
              ["total_turn_rad", num(turnField(pathTurnPeak, "total_turn_rad"))],
              ["corner_ratio", num(turnField(pathTurnPeak, "corner_ratio"))],
            ]),
      ],
      ["loop_gap_count", num(loopGapCount)],
      [
        "max_loop_gap",
        maxLoopGap === undefined
          ? nul
          : object([
              ["node", field(maxLoopGap, "node") ?? str("")],
              ["world_translation_units", field(field(maxLoopGap, "loop_gap"), "world_translation_units") ?? num(0)],
              ["world_rotation_rad", field(field(maxLoopGap, "loop_gap"), "world_rotation_rad") ?? num(0)],
              ["world_scale", field(field(maxLoopGap, "loop_gap"), "world_scale") ?? num(0)],
            ]),
      ],
      ["contact_count", num(contacts.length)],
      ["contact_exceeded_count", num(contactExceededCount)],
      [
        "max_contact_slide",
        maxContactSlide === undefined
          ? nul
          : object([
              ["node", field(maxContactSlide, "node") ?? str("")],
              ["window_index", field(maxContactSlide, "window_index") ?? num(0)],
              ["max_slide_units", field(maxContactSlide, "max_slide_units") ?? num(0)],
              ["exceeds_tolerance", field(maxContactSlide, "exceeds_tolerance") ?? nul],
            ]),
      ],
      ["joint_limit_count", num(limits.length)],
      ["joint_limit_violated_count", num(jointLimitViolatedCount)],
      [
        "max_joint_deviation",
        maxJointDeviation === undefined
          ? nul
          : object([
              ["node", field(maxJointDeviation, "node") ?? str("")],
              ["max_deviation_rad", field(maxJointDeviation, "max_deviation_rad") ?? num(0)],
              ["violated", field(maxJointDeviation, "violated") ?? bool(false)],
            ]),
      ],
      ["issue_count", num(issues.length)],
      ["issue_error_count", num(issueErrorCount)],
      ["issue_warning_count", num(issues.length - issueErrorCount)],
      ["issues_truncated", field(report, "truncated") ?? bool(false)],
    ];
    return { kind: "object", entries: entries.map(([key, value]) => [key, quoteString(key), value]) };
  }

  /// Compact mesh triangle summary: complete counts plus the slot orientation
  /// roll-up, never the bounded issue list itself.
  function meshSummary(report) {
    const slots = itemsOf(field(report, "slots"));
    const issues = itemsOf(field(report, "issues"));
    const count = (name) => num(numberValue(field(report, name)) ?? 0);
    const total = (items, name) =>
      items.reduce((sum, item) => sum + (numberValue(field(item, name)) ?? 0), 0);
    let minAreaRatio;
    for (const slot of slots) {
      const ratio = field(slot, "min_area_ratio");
      if (ratio === undefined || ratio.kind === "null") continue;
      const value = numberValue(ratio);
      if (minAreaRatio === undefined || value < minAreaRatio) minAreaRatio = value;
    }
    const entries = [
      ["clip", field(report, "clip") ?? str("")],
      ["looping", field(report, "looping") ?? bool(false)],
      ["duration_s", count("duration_s")],
      ["sample_count", count("sample_count")],
      ["sample_dt_s", count("sample_dt_s")],
      ["samples_evaluated", count("samples_evaluated")],
      ["triangle_evaluations", count("triangle_evaluations")],
      ["skipped_triangles", count("skipped_triangles")],
      ["collapsed_evaluations", count("collapsed_evaluations")],
      ["inverted_evaluations", count("inverted_evaluations")],
      ["slot_count", num(slots.length)],
      ["triangle_count", num(total(slots, "triangle_count"))],
      ["mirrored_slot_count", num(slots.filter((slot) => booleanValue(field(slot, "mirrored")) === true).length)],
      ["orientation_undefined_samples", num(total(slots, "orientation_undefined_samples"))],
      ["min_area_ratio", minAreaRatio === undefined ? nul : num(minAreaRatio)],
      ["issue_count", num(issues.length)],
      ["issues_truncated", field(report, "truncated") ?? bool(false)],
    ];
    return { kind: "object", entries: entries.map(([key, value]) => [key, quoteString(key), value]) };
  }

  /// Compact pose defect summary: complete per-kind counts plus the health
  /// verdict, never the bounded finding list itself.
  function poseSummary(report) {
    const counts = field(report, "counts");
    const findings = itemsOf(field(report, "findings"));
    const count = (name) => num(numberValue(field(report, name)) ?? 0);
    const kindCount = (name) =>
      counts === undefined ? num(0) : num(numberValue(field(counts, name)) ?? 0);
    const entries = [
      ["clip", field(report, "clip") ?? str("")],
      ["pose", field(report, "pose") ?? nul],
      ["skin", field(report, "skin") ?? str("")],
      ["looping", field(report, "looping") ?? bool(false)],
      ["duration_s", count("duration_s")],
      ["sample_count", count("sample_count")],
      ["sample_dt_s", count("sample_dt_s")],
      ["samples_evaluated", count("samples_evaluated")],
      ["clipping", field(report, "clipping") ?? bool(true)],
      ["gap_count", kindCount("gap")],
      ["detached_part_count", kindCount("detached_part")],
      ["clipping_count", kindCount("clipping")],
      ["inverted_triangle_count", kindCount("inverted_triangle")],
      ["unstable_weights_count", kindCount("unstable_weights")],
      ["finding_count", num(findings.length)],
      ["findings_truncated", field(report, "truncated") ?? bool(false)],
      ["healthy", field(report, "healthy") ?? bool(false)],
    ];
    return { kind: "object", entries: entries.map(([key, value]) => [key, quoteString(key), value]) };
  }

  // Analyze argument members in the order the reference struct declares them:
  // that order appears in the `unknown field` list, and it decides which
  // missing member is named. Present members are validated in sorted key order,
  // because the reference deserialises arguments from a JSON value whose object
  // members are visited sorted.
  const ANALYZE_ARG_FIELDS = [
    "clip",
    "pose",
    "skin",
    "sample_count",
    "contact_windows",
    "joint_limits",
    "thresholds",
    "base_revision",
    "mode",
    "target",
    "report",
  ];
  const ANALYZE_REQUIRED_FIELDS = ["clip", "skin", "sample_count"];
  // Aggregated report members accepted by `mode: "report"`, in declaration
  // order. The adapter owns the numeric ranges and the exception shape, so this
  // surface only enforces the closed member set and each member's JSON type.
  const ANALYZE_REPORT_FIELDS = [
    "frame_rate",
    "arc_corner_ratio",
    "mesh",
    "collisions",
    "balance",
    "exceptions",
  ];

  /// Validate the nested `report` member of one `animator_analyze` call.
  function parseReportMembers(value) {
    const object = requireObject(value, "MotionReportOptions");
    rejectUnknownFields(object, ANALYZE_REPORT_FIELDS);
    const parsed = {};
    for (const key of sortedArgKeys(object)) {
      if (key === "arc_corner_ratio" || key === "frame_rate") {
        parsed[key] = object[key] === null ? null : expectF64(object[key]);
      } else if (key === "balance" || key === "collisions" || key === "mesh") {
        parsed[key] = expectBoolean(object[key]);
      } else if (key === "exceptions") {
        parsed.exceptions = expectArray(object.exceptions).map((entry) =>
          sortMemberKeys(requireObject(entry, "MotionReportException")),
        );
      }
    }
    return parsed;
  }
  // Members the adapter deserialises itself; their rejection is only visible
  // through the adapter, so their sorted position is resolved by probing.
  const ANALYZE_NESTED_FIELDS = ["contact_windows", "joint_limits", "thresholds"];

  function toolAnalyze(args) {
    if (!isLoaded()) return toolText(NOT_LOADED(), true);
    const current = revision();
    const parsed = {
      clip: undefined,
      pose: null,
      skin: undefined,
      sample_count: undefined,
      contact_windows: undefined,
      joint_limits: undefined,
      thresholds: undefined,
      base_revision: undefined,
      mode: "summary",
      target: "motion",
      report: undefined,
    };
    let envelope;
    try {
      const object = requireObject(args, "AnalyzeArgs");
      // `target` sorts last among the members, but a nested probe must already
      // know which adapter validates `thresholds`.
      const probeTarget =
        object.target === "mesh" ? "mesh" : object.target === "pose" ? "pose" : "motion";

      /// Ask the adapter to deserialise the given nested members and return the
      /// serde detail of a rejected one, or `null` when they parse.
      const probeNested = (members) => {
        const request = {
          clip: typeof parsed.clip === "string" ? parsed.clip : "",
          pose: typeof parsed.pose === "string" ? parsed.pose : null,
          skin: typeof parsed.skin === "string" ? parsed.skin : "",
          sample_count: typeof parsed.sample_count === "number" ? parsed.sample_count : 1,
        };
        if (probeTarget === "pose") {
          // Pose diagnostics own the defect thresholds; the other nested members
          // are motion-only and rejected by the surface before the adapter.
          if (members.includes("thresholds") && Object.hasOwn(object, "thresholds")) {
            request.thresholds = sortMemberKeys(object.thresholds);
          }
          const probe = parseTree(animator.pose_diagnostics_json(JSON.stringify(request)));
          if (booleanValue(field(probe, "ok")) === true) return null;
          const errorNode = field(probe, "error");
          if (stringValue(field(errorNode, "code")) !== "parse_error") return null;
          if (field(errorNode, "variant") !== undefined) return null;
          return wasmParseDetail(stringValue(field(errorNode, "message")) ?? "");
        }
        if (probeTarget === "mesh") {
          // Collapse thresholds are the only nested member mesh diagnostics own;
          // `contact_windows` and `joint_limits` are rejected before the adapter.
          if (members.includes("thresholds") && Object.hasOwn(object, "thresholds")) {
            request.thresholds = sortMemberKeys(object.thresholds);
          }
          const probe = parseTree(animator.diagnose_mesh_triangles_json(JSON.stringify(request)));
          if (booleanValue(field(probe, "ok")) === true) return null;
          const errorNode = field(probe, "error");
          if (stringValue(field(errorNode, "code")) !== "parse_error") return null;
          if (field(errorNode, "variant") !== undefined) return null;
          return wasmParseDetail(stringValue(field(errorNode, "message")) ?? "");
        }
        for (const name of members) request[name] = sortMemberKeys(object[name]);
        const probe = parseTree(animator.diagnose_motion_json(JSON.stringify(request)));
        if (booleanValue(field(probe, "ok")) === true) return null;
        const errorNode = field(probe, "error");
        if (stringValue(field(errorNode, "code")) !== "parse_error") return null;
        if (field(errorNode, "variant") !== undefined) return null;
        return wasmParseDetail(stringValue(field(errorNode, "message")) ?? "");
      };

      // One pass over the members the reference surface validates itself.
      let failure = null;
      for (const key of sortedArgKeys(object)) {
        if (!ANALYZE_ARG_FIELDS.includes(key)) {
          failure = { key, error: unknownFieldError(key, ANALYZE_ARG_FIELDS) };
          break;
        }
        if (ANALYZE_NESTED_FIELDS.includes(key)) continue;
        try {
          if (key === "base_revision") {
            const value = object.base_revision;
            if (value !== null) {
              if (typeof value !== "number") {
                throw new ArgumentError(`invalid type: ${describeJson(value)}, expected f64`);
              }
              parsed.base_revision = value;
            }
          } else if (key === "clip") {
            parsed.clip = expectString(requireField(object, "clip"));
          } else if (key === "mode") {
            parsed.mode = expectVariant(object.mode, ["summary", "full", "report"]);
          } else if (key === "pose") {
            parsed.pose = expectOptionalId(object.pose);
          } else if (key === "report") {
            parsed.report = parseReportMembers(object.report);
          } else if (key === "sample_count") {
            parsed.sample_count = expectU32(requireField(object, "sample_count"));
          } else if (key === "skin") {
            parsed.skin = expectString(requireField(object, "skin"));
          } else if (key === "target") {
            parsed.target = expectVariant(object.target, ["motion", "mesh", "pose"]);
          }
        } catch (error) {
          if (!(error instanceof ArgumentError)) throw error;
          failure = { key, error };
          break;
        }
      }

      const presentNested = ANALYZE_NESTED_FIELDS.filter((name) => Object.hasOwn(object, name));
      if (failure !== null) {
        // A rejected nested member only wins when it sorts before the failure
        // already found.
        const earlier = presentNested.filter((name) => name < failure.key);
        if (earlier.length > 0) {
          const detail = probeNested(earlier);
          if (detail !== null) throw new ArgumentError(detail);
        }
        throw failure.error;
      }

      // Missing members come after every present member, including a rejected
      // nested one.
      const missing = ANALYZE_REQUIRED_FIELDS.filter((name) => !Object.hasOwn(object, name));
      if (missing.length > 0) {
        if (presentNested.length > 0) {
          const detail = probeNested(presentNested);
          if (detail !== null) throw new ArgumentError(detail);
        }
        throw new ArgumentError(`missing field \`${missing[0]}\``);
      }

      // Motion-only members have no meaning for the mesh and pose diagnostics;
      // reject them rather than silently ignoring an argument the caller supplied.
      if (parsed.target !== "motion") {
        for (const name of ["contact_windows", "joint_limits"]) {
          if (Object.hasOwn(object, name)) {
            return toolText(
              commandFailure(
                current,
                simpleError("invalid_argument", `${name} applies only to target \"motion\"`),
              ),
              true,
            );
          }
        }
      }

      // The aggregated report reads the whole document in one request, so only
      // the motion target has a report to build and a report member outside
      // report mode is refused rather than silently ignored.
      if (parsed.mode === "report" && parsed.target !== "motion") {
        return toolText(
          commandFailure(
            current,
            simpleError(
              "invalid_argument",
              `target \"${parsed.target}\" applies only to mode \"summary\" and \"full\"`,
            ),
          ),
          true,
        );
      }
      if (parsed.mode !== "report" && parsed.report !== undefined) {
        return toolText(
          commandFailure(
            current,
            simpleError("invalid_argument", 'report applies only to mode "report"'),
          ),
          true,
        );
      }

      parsed.contact_windows = Object.hasOwn(object, "contact_windows") ? sortMemberKeys(object.contact_windows) : undefined;
      parsed.joint_limits = Object.hasOwn(object, "joint_limits") ? sortMemberKeys(object.joint_limits) : undefined;
      parsed.thresholds = Object.hasOwn(object, "thresholds") ? sortMemberKeys(object.thresholds) : undefined;

      const request = {
        clip: parsed.clip,
        pose: parsed.pose,
        skin: parsed.skin,
        sample_count: parsed.sample_count,
      };
      if (parsed.mode === "report") {
        if (parsed.contact_windows !== undefined) request.contact_windows = parsed.contact_windows;
        if (parsed.joint_limits !== undefined) request.joint_limits = parsed.joint_limits;
        if (parsed.thresholds !== undefined) request.thresholds = parsed.thresholds;
        Object.assign(request, parsed.report ?? {});
        envelope = parseTree(animator.motion_report_json(JSON.stringify(request)));
      } else if (parsed.target === "pose") {
        // The shared runtime request is exactly `PoseDiagnosticRequest`: the
        // clip members plus the pose thresholds. A missing pose stays an
        // explicit null rather than an omitted member the adapter rejects.
        request.pose = parsed.pose;
        if (parsed.thresholds !== undefined) request.thresholds = parsed.thresholds;
        envelope = parseTree(animator.pose_diagnostics_json(JSON.stringify(request)));
      } else if (parsed.target === "mesh") {
        if (parsed.thresholds !== undefined) request.thresholds = parsed.thresholds;
        envelope = parseTree(animator.diagnose_mesh_triangles_json(JSON.stringify(request)));
      } else {
        if (parsed.contact_windows !== undefined) request.contact_windows = parsed.contact_windows;
        if (parsed.joint_limits !== undefined) request.joint_limits = parsed.joint_limits;
        if (parsed.thresholds !== undefined) request.thresholds = parsed.thresholds;

        // The adapter deserialises the request itself, so a rejected
        // `thresholds`/`contact_windows`/`joint_limits` member arrives as a serde
        // `parse request: ...` failure. The reference server parses arguments
        // before it looks at `base_revision` or the clip, so this failure is
        // resolved before the revision checks and re-prefixed with the surface's
        // own `parse arguments: ` wording and no byte position.
        envelope = parseTree(animator.diagnose_motion_json(JSON.stringify(request)));
      }
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(current, simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }

    const ok = booleanValue(field(envelope, "ok")) === true;
    const errorNode = ok ? null : field(envelope, "error");
    if (
      errorNode !== null &&
      stringValue(field(errorNode, "code")) === "parse_error" &&
      field(errorNode, "variant") === undefined
    ) {
      const detail = wasmParseDetail(stringValue(field(errorNode, "message")) ?? "");
      return toolText(
        failureEnvelope(current, simpleError("parse_error", `parse arguments: ${detail}`)),
        true,
      );
    }

    if (parsed.base_revision !== undefined) {
      const value = parsed.base_revision;
      if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value) || value > MAX_JS_SAFE_INTEGER) {
        return toolText(
          commandFailure(
            current,
            simpleError("invalid_argument", "base_revision must be a non-negative safe integer"),
          ),
          true,
        );
      }
      if (value !== current) {
        return toolText(
          commandFailure(current, {
            code: "stale_revision",
            message: `base_revision ${value} does not match current revision ${current}`,
            expected: value,
            actual: current,
          }),
          true,
        );
      }
    }

    if (errorNode !== null) {
      return toolText(detailedFailure(current, sortedTree(errorNode)), true);
    }
    const report = field(envelope, "report");
    const body =
      parsed.mode === "full" || parsed.mode === "report"
        ? emitTree(sortedTree(object([["ok", bool(true)], ["revision", num(current)], ["report", report]])))
        : emitTree(
            sortedTree(
              object([
                ["ok", bool(true)],
                ["revision", num(current)],
                ["summary", parsed.target === "mesh" ? meshSummary(report) : parsed.target === "pose" ? poseSummary(report) : analyzeSummary(report)],
              ]),
            ),
          );
    return toolText(body, false);
  }

  // --- animator_export -----------------------------------------------------

  function toolExport(args) {
    if (!isLoaded()) return toolText(NOT_LOADED(), true);
    let format;
    try {
      rejectUnknownFields(requireObject(args, "ExportArgs"), ["format"]);
      format = Object.hasOwn(args, "format") ? expectVariant(args.format, ["ron", "json"]) : "json";
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(revision(), simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }
    const current = revision();
    const envelope = parseTree(format === "ron" ? animator.export_ron() : animator.export_json());
    if (booleanValue(field(envelope, "ok")) !== true) {
      return toolText(contractFailure(current, field(envelope, "error")), true);
    }
    const body = emitTree(
      sortedTree(
        object([
          ["ok", bool(true)],
          ["revision", num(numberValue(field(envelope, "revision")) ?? current)],
          ["format", field(envelope, "format")],
          ["document", field(envelope, "document")],
        ]),
      ),
    );
    return toolText(body, false);
  }

  // --- animator_generate ---------------------------------------------------

  const GENERATE_FIELDS = {
    breathing: ["clip", "name", "torso", "duration_s", "torso_translation_units", "torso_rotation_rad", "easing"],
    walk_cycle: [
      "clip",
      "name",
      "bindings",
      "duration_s",
      "leg_swing_rad",
      "arm_swing_rad",
      "torso_bob_units",
      "phases",
      "easing",
      "stride_units",
      "speed_units_per_s",
      "support_fraction",
      "lift_units",
      "weight_shift_units",
      "arm_counter_swing",
    ],
    anticipation: [
      "clip",
      "name",
      "node",
      "duration_s",
      "translation_units",
      "rotation_rad",
      "easing",
    ],
    follow_through: [
      "clip",
      "name",
      "node",
      "duration_s",
      "lead_stop_s",
      "translation_units",
      "rotation_rad",
      "oscillations",
      "damping",
      "easing",
    ],
  };

  function toolGenerate(args) {
    if (!isLoaded()) return toolText(NOT_LOADED(), true);
    let parsed;
    try {
      rejectUnknownFields(requireObject(args, "GenerateArgs"), ["base_revision", "kind", "request"]);
      parsed = {
        base_revision: expectU64(requireField(args, "base_revision")),
        kind: expectVariant(requireField(args, "kind"), [
          "breathing",
          "walk_cycle",
          "anticipation",
          "follow_through",
        ]),
        request: requireField(args, "request"),
      };
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(revision(), simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }

    const current = revision();
    if (parsed.base_revision !== current) {
      return toolText(
        commandFailure(current, {
          code: "stale_revision",
          message: `base_revision ${parsed.base_revision} does not match current revision ${current}`,
          expected: parsed.base_revision,
          actual: current,
        }),
        true,
      );
    }

    // The Rust server reads the request into the runtime request struct, which
    // ignores unknown members; the adapter's own request struct rejects them, so
    // unknown members are dropped here and everything else is left to Rust.
    const request =
      isPlainObject(parsed.request)
        ? Object.fromEntries(
            Object.entries(parsed.request).filter(([key]) => GENERATE_FIELDS[parsed.kind].includes(key)),
          )
        : parsed.request;

    const envelope = parseTree(
      parsed.kind === "breathing"
        ? animator.generate_breathing_json(JSON.stringify(request))
        : parsed.kind === "walk_cycle"
          ? animator.generate_walk_cycle_json(JSON.stringify(request))
          : parsed.kind === "anticipation"
            ? animator.generate_anticipation_json(JSON.stringify(request))
            : animator.generate_follow_through_json(JSON.stringify(request)),
    );
    if (booleanValue(field(envelope, "ok")) !== true) {
      return toolText(proceduralFailure(current, field(envelope, "error"), parsed.kind), true);
    }

    const clip = field(envelope, "clip");
    const document = JSON.parse(animator.snapshot_json()).document;
    document.clips.push(JSON.parse(emitTree(clip)));
    const applied = parseTree(
      animator.apply_command_json(
        JSON.stringify({ base_revision: parsed.base_revision, command: { type: "replace_document", document } }),
      ),
    );
    if (booleanValue(field(applied, "ok")) !== true) {
      return toolText(emitTree(applied), true);
    }
    const appliedRevision = numberValue(field(applied, "revision")) ?? current;
    return toolText(emitTree(sortedTree(generateSummary(parsed.kind, request, clip, document, appliedRevision))), false);
  }

  /// Re-map adapter failures onto the Rust server's two shapes: a
  /// `parse_error` command failure for an unreadable request, and a
  /// `procedural_error` body for a rejected generation.
  function proceduralFailure(current, errorNode, kind) {
    const code = stringValue(field(errorNode, "code"));
    const variant = field(errorNode, "variant");
    if (code === "parse_error" && variant === undefined) {
      const detail = wasmParseDetail(stringValue(field(errorNode, "message")) ?? "");
      return commandFailure(current, simpleError("parse_error", `parse ${kind} request: ${detail}`));
    }
    return detailedFailure(current, sortedTree(errorNode));
  }

  function generateSummary(kind, request, clip, document, appliedRevision) {
    const tracks = itemsOf(field(clip, "transform_tracks"));
    const keyCount = tracks.reduce(
      (total, track) =>
        total +
        itemsOf(field(track, "translation")).length +
        itemsOf(field(track, "rotation")).length +
        itemsOf(field(track, "scale")).length,
      0,
    );
    const entries = [
      ["ok", bool(true)],
      ["revision", num(appliedRevision)],
      ["clip", field(clip, "id") ?? str("")],
      ["kind", rawStr(kind)],
      ["name", field(clip, "name") ?? str("")],
      ["duration_s", field(clip, "duration_s") ?? num(0)],
      ["looping", field(clip, "looping") ?? bool(false)],
      ["node_ids", array(tracks.map((track) => field(track, "node") ?? str("")))],
      ["track_count", num(tracks.length)],
      ["key_count", num(keyCount)],
      // Only the walk generator takes bindings, so only it can report one.
      ...(kind === "walk_cycle"
        ? [["feedback", array(walkCycleFeedback(kind, request, plainValue(clip), document).map(plainTree))]]
        : []),
    ];
    return { kind: "object", entries: entries.map(([key, value]) => [key, quoteString(key), value]) };
  }

  // --- animator_motion -----------------------------------------------------
  //
  // Bounded discovery and invocation for the parametric motion layer in
  // `parametric-motion.mjs`. It resolves anatomical roles from the loaded rig
  // and phrases jumps, actions and gestures as tables of pose presets, so the
  // caller names a template instead of a clip catalogue.
  //
  //   catalogue  discovery only: the closed template and preset tables, and,
  //              with a document loaded, which templates this rig supports.
  //   preview    the resolved plan - clip identity, every absolute key time and
  //              the channels it would key - with no write at all.
  //   apply      one `replace_document` at `base_revision`: one revision, one
  //              undo step, and every bone, track, key and time-range lock the
  //              store already enforces applies to the whole clip.
  //
  // An existing clip id is refused rather than replaced, so a generated clip
  // never rewrites another kind's tracks, and the four procedural generators
  // keep their own kinds in `animator_generate`.

  const MOTION_OPERATIONS = ["catalogue", "preview", "apply"];

  const motionFailure = (current, error) => detailedFailure(current, sortedTree(plainTree(error)));

  const motionRigTree = (rig) =>
    object([
      ["roles", plainTree(rig.roles)],
      ["lengths", plainTree(rig.lengths)],
      ["proportions", plainTree(rig.proportions)],
      ["capabilities", plainTree(rig.capabilities)],
      ["missing", plainTree(rig.missing)],
      ["warnings", plainTree(rig.warnings)],
    ]);

  /// One resolved phase row; `offset_s` is applied so the time is the key time.
  const motionPhaseTree = (row, offset) =>
    object([
      ["fraction", num(row.fraction)],
      ["time_s", num(Number((row.at + offset).toFixed(6)))],
      ["preset", rawStr(row.preset)],
      ["grounded", bool(row.grounded)],
    ]);

  /// Distinct key times of one built template, in increasing order.
  const motionKeyTimes = (built) => [...new Set(built.commands.map((command) => command.time_s))];

  /// One entry per keyed channel, in the order the commands were emitted.
  const motionChannelTrees = (built) => {
    const counts = new Map();
    for (const command of built.commands) {
      const key = `${command.node}\u0000${command.channel}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts].map(([key, keys]) => {
      const [node, channel] = key.split("\u0000");
      return object([["node", rawStr(node)], ["channel", rawStr(channel)], ["keys", num(keys)]]);
    });
  };

  function toolMotion(args) {
    let parsed;
    try {
      rejectUnknownFields(requireObject(args, "MotionArgs"), [
        "operation",
        "base_revision",
        "template",
        "preset",
        "controls",
        "amplitude",
        "bend",
      ]);
      parsed = {
        operation: expectVariant(requireField(args, "operation"), MOTION_OPERATIONS),
        ...(Object.hasOwn(args, "base_revision") ? { base_revision: expectU64(args.base_revision) } : {}),
        ...(Object.hasOwn(args, "template") ? { template: expectString(args.template) } : {}),
        ...(Object.hasOwn(args, "preset") ? { preset: expectString(args.preset) } : {}),
        ...(Object.hasOwn(args, "controls") ? { controls: args.controls } : {}),
        ...(Object.hasOwn(args, "amplitude") ? { amplitude: expectF64(args.amplitude) } : {}),
        ...(Object.hasOwn(args, "bend") ? { bend: expectF64(args.bend) } : {}),
      };
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(revision(), simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }

    const current = revision();
    const document = isLoaded() ? JSON.parse(animator.snapshot_json()).document : undefined;
    if (parsed.operation === "catalogue") return motionCatalogue(document);
    if (document === undefined) return toolText(NOT_LOADED(), true);

    const subjects = [parsed.template, parsed.preset].filter((value) => value !== undefined);
    if (subjects.length !== 1) {
      return toolText(
        commandFailure(current, simpleError("invalid_argument", "exactly one of template or preset is required")),
        true,
      );
    }
    if (parsed.operation === "apply" && parsed.base_revision === undefined) {
      return toolText(
        commandFailure(current, simpleError("invalid_argument", "apply requires base_revision")),
        true,
      );
    }
    if (parsed.operation === "apply" && parsed.base_revision !== current) {
      const requested = parsed.base_revision;
      return toolText(
        commandFailure(current, {
          code: "stale_revision",
          message: `base_revision ${requested} does not match current revision ${current}`,
          expected: requested,
          actual: current,
        }),
        true,
      );
    }

    return parsed.template !== undefined
      ? motionTemplate(parsed, document, current)
      : motionPreset(parsed, document, current);
  }

  function motionCatalogue(document) {
    const rig = document === undefined ? undefined : resolveRigRoles(document);
    const entries = Object.entries(MOTION_TEMPLATES).map(([id, template]) => {
      const support = rig?.ok ? buildMotion(document, { template: id, controls: {} }) : undefined;
      return object([
        ["id", rawStr(id)],
        ["kind", rawStr(template.kind)],
        ["name", str(template.name)],
        ["summary", str(template.summary)],
        ["base_duration_s", num(template.base_duration_s)],
        ["looping", bool(template.looping)],
        ["requires", array(template.requires.map(rawStr))],
        ["controls", array(template.controls.map(rawStr))],
        ...(support === undefined
          ? []
          : [
              ["supported", bool(support.ok)],
              ...(support.ok ? [] : [["missing", plainTree(support.error.details?.missing ?? [])]]),
            ]),
      ]);
    });
    return toolText(
      emitTree(
        object([
          ["ok", bool(true)],
          ["revision", num(revision())],
          ["operation", rawStr("catalogue")],
          ["format", num(PARAMETRIC_MOTION_FORMAT)],
          ["kinds", array(MOTION_KINDS.map(rawStr))],
          ["styles", array(MOTION_STYLES.map(rawStr))],
          ["amplitude_range", array([num(0.25), num(2)])],
          ["bend_range", array([num(0), num(2)])],
          ["templates", array(entries)],
          [
            "presets",
            array(
              Object.entries(POSE_PRESETS).map(([id, preset]) =>
                object([["id", rawStr(id)], ["summary", str(preset.summary)]]),
              ),
            ),
          ],
          ...(rig?.ok ? [["rig", motionRigTree(rig)]] : []),
        ]),
      ),
      false,
    );
  }

  function motionTemplate(parsed, document, current) {
    const built = buildMotion(document, { template: parsed.template, controls: parsed.controls ?? {} });
    if (!built.ok) return toolText(motionFailure(current, built.error), true);
    const clip = clipOf(built);
    const identity = [
      ["template", rawStr(built.template)],
      ["kind", rawStr(built.kind)],
      ["clip", rawStr(built.clip.id)],
      ["name", rawStr(built.clip.name)],
      ["duration_s", num(built.clip.duration_s)],
      ["looping", bool(built.clip.looping)],
    ];
    const counts = [
      ["track_count", num(clip.transform_tracks.length)],
      ["key_count", num(built.commands.length)],
      ["key_times", array(motionKeyTimes(built).map(num))],
    ];

    if (parsed.operation === "preview") {
      return toolText(
        emitTree(
          object([
            ["ok", bool(true)],
            ["operation", rawStr("preview")],
            ["revision", num(current)],
            ...identity,
            ...counts,
            ["phases", array(built.phases.map((row) => motionPhaseTree(row, built.controls.timing.offset_s)))],
            ["channels", array(motionChannelTrees(built))],
            ["controls", plainTree(built.controls)],
            ["rig", motionRigTree(resolveRigRoles(document))],
          ]),
        ),
        false,
      );
    }

    if ((document.clips ?? []).some((entry) => entry.id === built.clip.id)) {
      return toolText(
        motionFailure(current, {
          code: "invalid_argument",
          message: `clip ${built.clip.id} already exists; pass another controls.clip`,
        }),
        true,
      );
    }

    // The clip and the annotation that tags it are written as one replaced
    // document: a refused request leaves the store, the revision and the undo
    // history untouched.
    const next = structuredClone(document);
    next.clips = [...(next.clips ?? []), clip];
    next.annotations = [
      ...(next.annotations ?? []),
      {
        target: { kind: "clip", clip: built.clip.id },
        roles: [built.kind],
        tags: ["parametric", `template:${built.template}`, `style:${built.controls.style}`],
      },
    ];
    const applied = parseTree(
      animator.apply_command_json(
        JSON.stringify({
          base_revision: parsed.base_revision,
          command: { type: "replace_document", document: next },
        }),
      ),
    );
    if (booleanValue(field(applied, "ok")) !== true) return toolText(emitTree(applied), true);
    return toolText(
      emitTree(
        object([
          ["ok", bool(true)],
          ["operation", rawStr("apply")],
          ["revision", num(numberValue(field(applied, "revision")) ?? current)],
          ...identity,
          ...counts,
        ]),
      ),
      false,
    );
  }

  function motionPreset(parsed, document, current) {
    const built = buildPose(document, {
      preset: parsed.preset,
      ...(parsed.amplitude === undefined ? {} : { amplitude: parsed.amplitude }),
      ...(parsed.bend === undefined ? {} : { bend: parsed.bend }),
    });
    if (!built.ok) return toolText(motionFailure(current, built.error), true);
    const updates = built.ops.map((op) => op.id);
    if (parsed.operation === "preview") {
      return toolText(
        emitTree(
          object([
            ["ok", bool(true)],
            ["operation", rawStr("preview")],
            ["revision", num(current)],
            ["preset", rawStr(built.preset)],
            ["summary", str(built.summary)],
            ["amplitude", num(built.amplitude)],
            ["nodes", array(updates.map(rawStr))],
            ["skipped", array(built.skipped.map(rawStr))],
            ["pose", plainTree(built.pose)],
          ]),
        ),
        false,
      );
    }

    const byId = new Map(built.ops.map((op) => [op.id, op.fields.local]));
    const next = structuredClone(document);
    for (const node of next.skeleton.nodes) {
      const local = byId.get(node.id);
      if (local !== undefined) node.local = local;
    }
    const applied = parseTree(
      animator.apply_command_json(
        JSON.stringify({
          base_revision: parsed.base_revision,
          command: { type: "replace_document", document: next },
        }),
      ),
    );
    if (booleanValue(field(applied, "ok")) !== true) return toolText(emitTree(applied), true);
    return toolText(
      emitTree(
        object([
          ["ok", bool(true)],
          ["operation", rawStr("apply")],
          ["revision", num(numberValue(field(applied, "revision")) ?? current)],
          ["preset", rawStr(built.preset)],
          ["amplitude", num(built.amplitude)],
          ["nodes", array(updates.map(rawStr))],
          ["skipped", array(built.skipped.map(rawStr))],
        ]),
      ),
      false,
    );
  }


  // --- animator_variants ---------------------------------------------------

  function toolVariants(args) {
    if (!isLoaded()) return toolText(NOT_LOADED(), true);
    let parsed;
    try {
      rejectUnknownFields(requireObject(args, "VariantsArgs"), ["request", "times_s", "nodes"]);
      parsed = {
        request: requireField(args, "request"),
        ...(Object.hasOwn(args, "times_s") ? { times_s: args.times_s } : {}),
        ...(Object.hasOwn(args, "nodes") ? { nodes: args.nodes } : {}),
      };
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(revision(), simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }
    // The adapter's preview input rejects unknown members, so the tool fields
    // are passed through unchanged and Rust validates the closed request.
    const envelope = parseTree(
      animator.preview_motion_variants_json(JSON.stringify(parsed)),
    );
    return toolText(emitTree(sortedTree(envelope)), booleanValue(field(envelope, "ok")) !== true);
  }

  // --- animator_checkpoint -------------------------------------------------

  // In-session snapshots for recovery. Each checkpoint holds the validated
  // document text captured at one revision, so restoring it is an ordinary
  // `replace_document` at the caller's `base_revision`: the store rejects a stale
  // request without writing, the revision advances and the replaced document
  // stays in the undo history. Storage is bounded by count, name length and total
  // text bytes, and a save refuses to overwrite a name without `replace: true`,
  // so neither the document nor a snapshot is ever replaced implicitly.
  const CHECKPOINT_LIMIT = 8;
  const CHECKPOINT_NAME_MAX_CHARS = 64;
  const CHECKPOINT_BUDGET_BYTES = 4 * 1024 * 1024;

  const checkpoints = new Map();

  const checkpointTotalBytes = () => {
    let total = 0;
    for (const entry of checkpoints.values()) total += entry.bytes;
    return total;
  };

  const checkpointBody = (entry) =>
    object([
      ["name", rawStr(entry.name)],
      ["revision", num(entry.revision)],
      ["bytes", num(entry.bytes)],
    ]);

  const checkpointListBody = () =>
    array([...checkpoints.keys()].sort().map((name) => checkpointBody(checkpoints.get(name))));

  /// `{ error }` for one rejected checkpoint request. Every rejection before the
  /// restore write leaves the document, revision and history untouched.
  const checkpointFailure = (current, message) =>
    commandFailure(current, simpleError("invalid_argument", message));

  function toolCheckpoint(args) {
    if (!isLoaded()) return toolText(NOT_LOADED(), true);
    let operation;
    let name;
    let against;
    let baseRevision;
    let replace = false;
    try {
      const object = requireObject(args, "CheckpointArgs");
      rejectUnknownFields(object, ["operation", "name", "against", "base_revision", "replace"]);
      operation = expectVariant(requireField(object, "operation"), ["save", "list", "restore", "drop", "compare"]);
      if (operation !== "list") {
        name = expectString(requireField(object, "name"));
        const length = [...name].length;
        if (length === 0) throw new ArgumentError("checkpoint name must not be empty");
        if (length > CHECKPOINT_NAME_MAX_CHARS) {
          throw new ArgumentError(`checkpoint name must be at most ${CHECKPOINT_NAME_MAX_CHARS} characters`);
        }
      }
      if (Object.hasOwn(object, "against") && object.against !== null) {
        if (operation !== "compare") throw new ArgumentError("against is only valid for compare");
        against = expectString(object.against);
        const length = [...against].length;
        if (length === 0) throw new ArgumentError("checkpoint name must not be empty");
        if (length > CHECKPOINT_NAME_MAX_CHARS) {
          throw new ArgumentError(`checkpoint name must be at most ${CHECKPOINT_NAME_MAX_CHARS} characters`);
        }
      }
      if (operation === "restore") baseRevision = expectU64(requireField(object, "base_revision"));
      if (Object.hasOwn(object, "replace") && object.replace !== null) {
        if (typeof object.replace !== "boolean") {
          throw new ArgumentError(`invalid type: ${describeJson(object.replace)}, expected a boolean`);
        }
        replace = object.replace;
      }
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(revision(), simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }

    const current = revision();

    if (operation === "list") {
      return toolText(
        emitTree(
          sortedTree(
            object([
              ["ok", bool(true)],
              ["revision", num(current)],
              ["operation", rawStr("list")],
              ["checkpoints", checkpointListBody()],
              ["limit", num(CHECKPOINT_LIMIT)],
              ["total_bytes", num(checkpointTotalBytes())],
            ]),
          ),
        ),
        false,
      );
    }

    const existing = checkpoints.get(name);
    if (operation === "compare") {
      if (existing === undefined) {
        return toolText(checkpointFailure(current, `unknown checkpoint ${name}`), true);
      }
      let targetRevision = current;
      let targetName = null;
      let targetDocument = plainValue(field(parseTree(animator.snapshot_json()), "document"));
      if (against !== undefined) {
        const other = checkpoints.get(against);
        if (other === undefined) {
          return toolText(checkpointFailure(current, `unknown checkpoint ${against}`), true);
        }
        targetRevision = other.revision;
        targetName = other.name;
        targetDocument = JSON.parse(other.text);
      }
      const diff = diffDocuments(JSON.parse(existing.text), targetDocument);
      const summary = summarizeDocumentDiff(diff);
      const targetEntries = [
        ["kind", rawStr(targetName === null ? "document" : "checkpoint")],
        ["revision", num(targetRevision)],
      ];
      if (targetName !== null) targetEntries.push(["name", rawStr(targetName)]);
      return toolText(
        emitTree(
          sortedTree(
            object([
              ["ok", bool(true)],
              ["revision", num(current)],
              ["operation", rawStr("compare")],
              ["checkpoint", checkpointBody(existing)],
              ["target", object(targetEntries)],
              ["checkpoints", checkpointListBody()],
              ["limit", num(CHECKPOINT_LIMIT)],
              ["total_bytes", num(checkpointTotalBytes())],
              ["change_count", num(diff.change_count)],
              ["truncated", bool(summary.truncated)],
              ["changed_node_ids", array(summary.changed_node_ids.map((id) => str(id)))],
              ["clips", array(summary.clips.map(compareClipTree()))],
              ["changes", array(diff.changes.map(changeTree))],
            ]),
          ),
        ),
        false,
      );
    }

    if (operation === "save") {
      if (existing !== undefined && !replace) {
        return toolText(
          checkpointFailure(current, `checkpoint ${name} already exists; pass replace:true to replace it`),
          true,
        );
      }
      if (existing === undefined && checkpoints.size >= CHECKPOINT_LIMIT) {
        return toolText(
          checkpointFailure(current, `checkpoint limit ${CHECKPOINT_LIMIT} reached; drop a checkpoint first`),
          true,
        );
      }
      const text = JSON.stringify(JSON.parse(animator.snapshot_json()).document);
      const bytes = Buffer.byteLength(text, "utf8");
      const used = checkpointTotalBytes() - (existing?.bytes ?? 0);
      if (used + bytes > CHECKPOINT_BUDGET_BYTES) {
        return toolText(
          checkpointFailure(
            current,
            `checkpoint storage is limited to ${CHECKPOINT_BUDGET_BYTES} bytes; drop a checkpoint first`,
          ),
          true,
        );
      }
      const entry = { name, revision: current, text, bytes };
      checkpoints.set(name, entry);
      return toolText(
        emitTree(
          sortedTree(
            object([
              ["ok", bool(true)],
              ["revision", num(current)],
              ["operation", rawStr("save")],
              ["checkpoint", checkpointBody(entry)],
              ["checkpoints", checkpointListBody()],
              ["limit", num(CHECKPOINT_LIMIT)],
              ["total_bytes", num(checkpointTotalBytes())],
            ]),
          ),
        ),
        false,
      );
    }

    if (existing === undefined) {
      return toolText(checkpointFailure(current, `unknown checkpoint ${name}`), true);
    }

    if (operation === "drop") {
      checkpoints.delete(name);
      return toolText(
        emitTree(
          sortedTree(
            object([
              ["ok", bool(true)],
              ["revision", num(current)],
              ["operation", rawStr("drop")],
              ["checkpoint", checkpointBody(existing)],
              ["checkpoints", checkpointListBody()],
              ["limit", num(CHECKPOINT_LIMIT)],
              ["total_bytes", num(checkpointTotalBytes())],
            ]),
          ),
        ),
        false,
      );
    }

    // restore: one explicit, revisioned `replace_document`, so a stale
    // `base_revision` is refused by the store and a successful restore is itself
    // one undo step.
    const applied = parseTree(
      animator.apply_command_json(
        JSON.stringify({
          base_revision: baseRevision,
          command: { type: "replace_document", document: JSON.parse(existing.text) },
        }),
      ),
    );
    if (booleanValue(field(applied, "ok")) !== true) return toolText(emitTree(applied), true);
    const restoredRevision = numberValue(field(applied, "revision")) ?? baseRevision;
    return toolText(
      emitTree(
        sortedTree(
          object([
            ["ok", bool(true)],
            ["revision", num(restoredRevision)],
            ["operation", rawStr("restore")],
            ["checkpoint", checkpointBody(existing)],
            ["checkpoints", checkpointListBody()],
            ["limit", num(CHECKPOINT_LIMIT)],
            ["total_bytes", num(checkpointTotalBytes())],
          ]),
        ),
      ),
      false,
    );
  }

  // --- animator_rig --------------------------------------------------------

  /// One `animator_rig` call: a read-only plan, or that plan committed as one
  /// revisioned and undoable batch. Only the two landmark rig exports are used,
  /// so hierarchy, pivots, lengths, slot bindings, optional IK, partial chains
  /// and locked manual corrections all come from the shared document planner.
  function toolRig(args) {
    if (!isLoaded()) return toolText(NOT_LOADED(), true);
    let parsed;
    try {
      parsed = parseRigArguments(args);
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(revision(), simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }

    const current = revision();
    if (parsed.operation === "apply") {
      if (parsed.base_revision === undefined) {
        return toolText(
          commandFailure(current, simpleError("invalid_argument", "apply requires base_revision")),
          true,
        );
      }
      if (parsed.base_revision !== current) {
        return toolText(
          commandFailure(current, {
            code: "stale_revision",
            message: `base_revision ${parsed.base_revision} does not match current revision ${current}`,
            expected: parsed.base_revision,
            actual: current,
          }),
          true,
        );
      }
    }

    // The adapter borrows the document for a preview and executes the whole plan
    // as one batch for an apply, so a refusal writes nothing and a success is
    // exactly one undo step. Inferred links are the adapter's own: an omitted or
    // empty `links` list is resolved from the shared joint-role vocabulary.
    const raw =
      parsed.operation === "preview"
        ? animator.rig_from_landmarks_preview_json(JSON.stringify(parsed.request))
        : animator.rig_from_landmarks_apply_json(
            JSON.stringify({ base_revision: parsed.base_revision, ...parsed.request }),
          );
    const envelope = parseTree(raw);
    const errorNode = booleanValue(field(envelope, "ok")) === true ? null : field(envelope, "error");
    if (errorNode !== null && stringValue(field(errorNode, "code")) === "parse_error") {
      const detail = wasmParseDetail(stringValue(field(errorNode, "message")) ?? "");
      return toolText(
        commandFailure(current, simpleError("parse_error", `parse arguments: ${detail}`)),
        true,
      );
    }
    return toolText(emitTree(envelope), booleanValue(field(envelope, "ok")) !== true);
  }

  /// Parse one `animator_rig` argument object into the planner request.
  ///
  /// Nested members are re-keyed in sorted order before they reach the adapter,
  /// so a request with several invalid members reports the same first failure a
  /// reference server would.
  function parseRigArguments(args) {
    const object = requireObject(args, "RigArgs");
    rejectUnknownFields(object, [
      "operation",
      "base_revision",
      "anchors",
      "links",
      "slots",
      "constraints",
      "locked",
      "selection",
    ]);
    const operation = expectVariant(requireField(object, "operation"), RIG_OPERATIONS);
    const request = { anchors: parseRigAnchors(requireField(object, "anchors")) };
    if (Object.hasOwn(object, "links")) request.links = parseRigLinks(object.links);
    if (Object.hasOwn(object, "slots")) request.slots = parseRigSlots(object.slots);
    if (Object.hasOwn(object, "constraints")) request.constraints = parseRigConstraints(object.constraints);
    if (Object.hasOwn(object, "locked")) request.locked = parseRigIds(object.locked, RIG_LIMITS.locked, "locked");
    // An empty selection is refused by the planner with its own
    // `invalid_argument`, so omission (every chain) stays distinct from a
    // selection that names nothing.
    if (Object.hasOwn(object, "selection")) {
      request.selection = parseRigIds(object.selection, RIG_LIMITS.selection, "selection");
    }
    return {
      operation,
      ...(Object.hasOwn(object, "base_revision")
        ? { base_revision: expectU64(object.base_revision, "base_revision") }
        : {}),
      request,
    };
  }

  /// One landmark anchor: `{ id, x, y, rotation_rad?, scale? }` in document space.
  function parseRigAnchors(value) {
    const listed = expectArray(value);
    if (listed.length === 0) throw new ArgumentError("anchors must have at least one entry");
    if (listed.length > RIG_LIMITS.anchors) {
      throw new ArgumentError(`anchors must have at most ${RIG_LIMITS.anchors} entries`);
    }
    return listed.map((entry) => {
      const anchor = sortMemberKeys(requireObject(entry, "RigAnchor"));
      rejectUnknownFields(anchor, ["id", "x", "y", "rotation_rad", "scale"]);
      let scale;
      if (Object.hasOwn(anchor, "scale")) {
        scale = sortMemberKeys(requireObject(anchor.scale, "Vec2"));
        rejectUnknownFields(scale, ["x", "y"]);
        expectF64(requireField(scale, "x"));
        expectF64(requireField(scale, "y"));
      }
      return {
        id: expectString(requireField(anchor, "id")),
        x: expectF64(requireField(anchor, "x")),
        y: expectF64(requireField(anchor, "y")),
        ...(Object.hasOwn(anchor, "rotation_rad")
          ? { rotation_rad: expectF64(anchor.rotation_rad) }
          : {}),
        ...(scale === undefined ? {} : { scale }),
      };
    });
  }

  /// Confirmed `{ parent, child }` links; an omitted or empty list is inferred.
  function parseRigLinks(value) {
    const listed = expectArray(value);
    if (listed.length > RIG_LIMITS.links) {
      throw new ArgumentError(`links must have at most ${RIG_LIMITS.links} entries`);
    }
    return listed.map((entry) => {
      const link = sortMemberKeys(requireObject(entry, "RigLink"));
      rejectUnknownFields(link, ["parent", "child"]);
      return {
        parent: expectString(requireField(link, "parent")),
        child: expectString(requireField(link, "child")),
      };
    });
  }

  /// Artwork slot bindings to write in the same batch.
  function parseRigSlots(value) {
    const listed = expectArray(value);
    if (listed.length > RIG_LIMITS.slots) {
      throw new ArgumentError(`slots must have at most ${RIG_LIMITS.slots} entries`);
    }
    return listed.map((entry) => {
      const binding = sortMemberKeys(requireObject(entry, "RigSlotBinding"));
      rejectUnknownFields(binding, ["slot", "bone"]);
      return {
        slot: expectString(requireField(binding, "slot")),
        bone: expectString(requireField(binding, "bone")),
      };
    });
  }

  /// Optional IK and other constraints, exactly the `animator_apply` kind shape.
  function parseRigConstraints(value) {
    const listed = expectArray(value);
    if (listed.length > RIG_LIMITS.constraints) {
      throw new ArgumentError(`constraints must have at most ${RIG_LIMITS.constraints} entries`);
    }
    return listed.map((entry) => {
      const constraint = sortMemberKeys(requireObject(entry, "RigConstraint"));
      rejectUnknownFields(constraint, ["id", "name", "enabled", "blend", "kind"]);
      expectString(requireField(constraint, "id"));
      const kind = requireObject(requireField(constraint, "kind"), "ConstraintKind");
      expectString(requireField(sortMemberKeys(kind), "kind"));
      if (Object.hasOwn(constraint, "name")) expectString(constraint.name);
      if (Object.hasOwn(constraint, "enabled")) expectBoolean(constraint.enabled);
      if (Object.hasOwn(constraint, "blend")) expectF64(constraint.blend);
      return constraint;
    });
  }

  /// Node ids: `{ locked }` or `{ selection }`, bounded.
  function parseRigIds(value, bound, member) {
    const listed = expectArray(value);
    if (listed.length > bound) throw new ArgumentError(`${member} must have at most ${bound} entries`);
    return listed.map(expectString);
  }

  // --- animator_mesh -------------------------------------------------------

  /// One `animator_mesh` workflow on one selected part. The helper resolves
  /// the part and node ids from the private snapshot, then forwards the same
  /// revisioned commands `animator_apply` would take, as one atomic batch. A
  /// rigid image attachment is never converted, so a sprite that only follows
  /// its slot bone stays a sprite.
  function toolMesh(args) {
    if (!isLoaded()) return toolText(NOT_LOADED(), true);
    let parsed;
    try {
      parsed = parseMeshArguments(args);
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return toolText(
        commandFailure(revision(), simpleError("parse_error", `parse arguments: ${error.message}`)),
        true,
      );
    }

    const current = revision();
    if (parsed.base_revision !== current) {
      return toolText(
        commandFailure(current, {
          code: "stale_revision",
          message: `base_revision ${parsed.base_revision} does not match current revision ${current}` ,
          expected: parsed.base_revision,
          actual: current,
        }),
        true,
      );
    }

    const located = locateMeshAttachment(meshDocument(), parsed.slot, parsed.attachment);
    if (located.error !== undefined) {
      return toolText(commandFailure(current, simpleError(located.error.code, located.error.message)), true);
    }
    const info = meshInfoOf(located.attachment);
    if (info.kind === "linked_mesh") {
      return toolText(
        commandFailure(
          current,
          simpleError(
            "invalid_argument",
            `attachment ${parsed.attachment} is a linked_mesh; edit its concrete source ${info.source}` ,
          ),
        ),
        true,
      );
    }

    switch (parsed.operation) {
      case "rigid":
        return meshRigid(parsed, current, info, located.attachment);
      case "contour":
        return meshContour(parsed, current, info);
      case "paint":
        return meshPaint(parsed, current, info);
      case "correct":
        return meshCorrect(parsed, current, info);
      case "normalize":
        return meshNormalize(parsed, current, info);
      default:
        return meshLocks(parsed, current, info);
    }
  }

  /// Bind the selected part rigidly. A mesh is rigid on `bone` for every
  /// vertex, except where persistent locks are authoritative: a locked cell
  /// keeps the share the document already stores, so `bone` receives the
  /// remaining budget and a vertex whose locked shares already fill it is left
  /// alone. A locked cell on `bone` that stores a different value refuses the
  /// whole batch, so no lock is ever rewritten and nothing is committed. An
  /// image attachment is already rigid on its slot bone, so it is returned
  /// unchanged without spending a revision.
  function meshRigid(parsed, current, info, attachment) {
    if (info.kind === "image") return meshSuccess(parsed, current, false, info);
    if (info.kind !== "mesh") return meshUnsupported(parsed, current);
    if (parsed.bone === undefined) {
      return toolText(
        commandFailure(current, simpleError("invalid_argument", "rigid requires bone")),
        true,
      );
    }
    const vertices = meshRange(info.vertices);
    if (vertices.length === 0) {
      return toolText(
        commandFailure(current, simpleError("invalid_argument", "the mesh has no vertices to bind")),
        true,
      );
    }
    const rows = meshRigidRows(attachment.kind, parsed.bone, vertices);
    if (rows.error !== undefined) {
      return toolText(
        commandFailure(current, simpleError("invalid_argument", rows.error)),
        true,
      );
    }
    return meshApply(parsed, current, [
      {
        type: "set_mesh_vertex_weights",
        slot: parsed.slot,
        attachment: parsed.attachment,
        vertices,
        bone_influences: rows.rows,
      },
    ]);
  }

  /// The complete influence rows a rigid bind sends for one bone, in document
  /// row order with the target bone appended when the mesh does not have it
  /// yet. Every cell is decided per vertex: a persistently locked cell keeps
  /// its stored value, the unlocked target bone receives the budget the locked
  /// cells leave over, and every other unlocked cell becomes zero. The budget
  /// is never negative, so a vertex whose locked shares already reach 1 sends
  /// the target bone zero instead of an impossible sum. A target cell that is
  /// locked on another value is a refusal, because the batch would rewrite a
  /// lock; the store's own sum and lock checks stay the final authority.
  function meshRigidRows(kind, bone, vertices) {
    const influences = Array.isArray(kind?.bone_influences) ? kind.bone_influences : [];
    const locks = Array.isArray(kind?.bone_weight_locks) ? kind.bone_weight_locks : [];
    const locked = new Map(
      locks.map((lock) => [
        lock.bone,
        new Set(Array.isArray(lock.vertices) ? lock.vertices : []),
      ]),
    );
    const stored = new Map(
      influences.map((row) => [row.bone, Array.isArray(row.weights) ? row.weights : []]),
    );
    const names = influences.map((row) => row.bone);
    if (!names.includes(bone)) names.push(bone);
    const rows = names.map((name) => ({ bone: name, weights: [] }));
    for (const vertex of vertices) {
      let pinnedMass = 0;
      for (const row of influences) {
        if (row.bone === bone) continue;
        if (locked.get(row.bone)?.has(vertex) === true) {
          pinnedMass += stored.get(row.bone)?.[vertex] ?? 0;
        }
      }
      const budget = Math.max(0, 1 - pinnedMass);
      const targetLocked = locked.get(bone)?.has(vertex) === true;
      const targetStored = stored.get(bone)?.[vertex] ?? 0;
      if (targetLocked && Math.abs(targetStored - budget) > MESH_RIGID_EPSILON) {
        return {
          error: `vertex ${vertex} is locked on bone ${bone}; unlock it before binding rigidly` ,
        };
      }
      for (const row of rows) {
        const value = locked.get(row.bone)?.has(vertex) === true
          ? stored.get(row.bone)?.[vertex] ?? 0
          : row.bone === bone
            ? budget
            : 0;
        row.weights.push(value);
      }
    }
    return { rows };
  }

  /// Convert an image part to a contour mesh and, when `chain` is given, weight
  /// the new vertices across it in the same revision. The vertex count comes
  /// from a scratch store running the same conversion, so the batch can name
  /// every index without a first write. A mesh already selected is left as is
  /// unless a chain asks for weights.
  function meshContour(parsed, current, info) {
    let vertexCount = info.vertices;
    const commands = [];
    if (info.kind === "image") {
      if (parsed.alpha === undefined) {
        return toolText(
          commandFailure(
            current,
            simpleError("invalid_argument", "contour on an image requires alpha"),
          ),
          true,
        );
      }
      const convert = {
        type: "convert_image_attachment_to_mesh",
        slot: parsed.slot,
        attachment: parsed.attachment,
        alpha: parsed.alpha,
      };
      commands.push(convert);
      if (parsed.chain !== undefined) {
        try {
          vertexCount = meshConvertedVertexCount(convert, parsed);
        } catch (error) {
          return toolText(
            commandFailure(
              current,
              simpleError(
                "invalid_argument",
                error instanceof Error ? error.message : "the contour conversion was refused",
              ),
            ),
            true,
          );
        }
      }
    } else if (info.kind === "mesh") {
      if (parsed.alpha !== undefined) {
        return toolText(
          commandFailure(
            current,
            simpleError("invalid_argument", "alpha only applies when converting an image"),
          ),
          true,
        );
      }
    } else {
      return meshUnsupported(parsed, current);
    }

    if (parsed.chain !== undefined) {
      const vertices = meshRange(vertexCount);
      commands.push({
        type: "assign_automatic_mesh_weights",
        slot: parsed.slot,
        attachment: parsed.attachment,
        chain: parsed.chain,
        vertices,
        locks: parsed.chain.map(() => vertices.map(() => null)),
      });
    }
    if (commands.length === 0) return meshSuccess(parsed, current, false, info);
    return meshApply(parsed, current, commands);
  }

  /// Replace the named vertices with hand-authored weights. Persistent locks
  /// are enforced by the store inside the same batch, so a conflicting paint
  /// is refused and spends no revision.
  function meshPaint(parsed, current, info) {
    if (info.kind !== "mesh") return meshUnsupported(parsed, current);
    return meshApply(parsed, current, [
      {
        type: "set_mesh_vertex_weights",
        slot: parsed.slot,
        attachment: parsed.attachment,
        vertices: parsed.vertices,
        bone_influences: parsed.bone_influences,
      },
    ]);
  }

  /// Smooth or prune the selected vertices and normalize the same selection in
  /// one revision. Persistent locks stay pinned on both commands.
  function meshCorrect(parsed, current, info) {
    if (info.kind !== "mesh") return meshUnsupported(parsed, current);
    if (info.bones.length === 0) {
      return toolText(
        commandFailure(current, simpleError("invalid_argument", "the mesh has no weights to correct")),
        true,
      );
    }
    const vertices = parsed.vertices ?? meshRange(info.vertices);
    const locks = info.bones.map(() => vertices.map(() => false));
    const correction =
      parsed.mode === "prune"
        ? {
            type: "prune_mesh_weights",
            slot: parsed.slot,
            attachment: parsed.attachment,
            vertices,
            locks,
            threshold: parsed.threshold,
          }
        : {
            type: "smooth_mesh_weights",
            slot: parsed.slot,
            attachment: parsed.attachment,
            vertices,
            locks,
            iterations: parsed.iterations,
            strength: parsed.strength,
            prune_threshold: parsed.prune_threshold,
          };
    return meshApply(parsed, current, [
      correction,
      {
        type: "normalize_mesh_weights",
        slot: parsed.slot,
        attachment: parsed.attachment,
        vertices,
        locks,
      },
    ]);
  }

  /// Normalize one selection while every persistent lock stays bit-exact.
  function meshNormalize(parsed, current, info) {
    if (info.kind !== "mesh") return meshUnsupported(parsed, current);
    if (info.bones.length === 0) {
      return toolText(
        commandFailure(current, simpleError("invalid_argument", "the mesh has no weights to normalize")),
        true,
      );
    }
    const vertices = parsed.vertices ?? meshRange(info.vertices);
    return meshApply(parsed, current, [
      {
        type: "normalize_mesh_weights",
        slot: parsed.slot,
        attachment: parsed.attachment,
        vertices,
        locks: info.bones.map(() => vertices.map(() => false)),
      },
    ]);
  }

  /// Replace the persistent lock set, or clear it with an empty list.
  function meshLocks(parsed, current, info) {
    if (info.kind !== "mesh") return meshUnsupported(parsed, current);
    return meshApply(parsed, current, [
      {
        type: "set_mesh_weight_locks",
        slot: parsed.slot,
        attachment: parsed.attachment,
        locks: parsed.locks ?? [],
      },
    ]);
  }

  function meshUnsupported(parsed, current) {
    return toolText(
      commandFailure(
        current,
        simpleError(
          "invalid_argument",
          `attachment ${parsed.attachment} is not an image or mesh attachment` ,
        ),
      ),
      true,
    );
  }

  /// Commit one workflow as a single command or one atomic batch and re-read
  /// the selected part for a bounded summary. A refusal returns the store
  /// envelope unchanged, so the revision and history stay where they were.
  function meshApply(parsed, current, commands) {
    const payload = {
      base_revision: parsed.base_revision,
      command:
        commands.length === 1 ? commands[0] : { type: "batch", commands },
    };
    const envelope = parseTree(animator.apply_command_json(JSON.stringify(payload)));
    if (booleanValue(field(envelope, "ok")) !== true) return toolText(emitTree(envelope), true);
    const appliedRevision = numberValue(field(envelope, "revision")) ?? current;
    const located = locateMeshAttachment(meshDocument(), parsed.slot, parsed.attachment);
    if (located.error !== undefined) {
      return toolText(
        failureEnvelope(
          appliedRevision,
          simpleError("internal_error", "the committed mesh could not be read back"),
        ),
        true,
      );
    }
    return meshSuccess(parsed, appliedRevision, true, meshInfoOf(located.attachment));
  }

  /// The successful `animator_mesh` envelope: workspace identity, the stage
  /// result and bounded counts, never the weight payload itself.
  function meshSuccess(parsed, appliedRevision, changed, info) {
    return toolText(
      emitTree(
        sortedTree(
          object([
            ["ok", bool(true)],
            ["revision", num(appliedRevision)],
            ["operation", rawStr(parsed.operation)],
            ["changed", bool(changed)],
            ["slot", rawStr(parsed.slot)],
            ["attachment", rawStr(parsed.attachment)],
            ["kind", rawStr(info.kind)],
            ["vertex_count", num(info.vertices)],
            ["triangle_count", num(info.triangles)],
            ["bones", array(info.bones.map(rawStr))],
            ["locked_cells", num(info.lockedCells)],
          ]),
        ),
      ),
      false,
    );
  }

  /// Parse one `animator_mesh` argument object. Common members are shared and
  /// each operation closes its own extra members, so a field from another
  /// workflow is a parse error rather than silently ignored.
  function parseMeshArguments(args) {
    const object = requireObject(args, "MeshArgs");
    const operation = expectVariant(requireField(object, "operation"), MESH_OPERATIONS);
    rejectUnknownFields(object, [...MESH_COMMON_FIELDS, ...MESH_OPERATION_FIELDS[operation]]);
    const slot = expectString(requireField(object, "slot"));
    if (slot.length === 0) throw new ArgumentError("slot must not be empty");
    const attachment = expectString(requireField(object, "attachment"));
    if (attachment.length === 0) throw new ArgumentError("attachment must not be empty");
    const parsed = {
      operation,
      slot,
      attachment,
      base_revision: expectU64(requireField(object, "base_revision")),
    };

    switch (operation) {
      case "rigid":
        parsed.bone = meshId(requireField(object, "bone"), "bone");
        break;
      case "contour":
        if (Object.hasOwn(object, "alpha")) parsed.alpha = parseMeshAlpha(object.alpha);
        if (Object.hasOwn(object, "chain")) parsed.chain = parseMeshChain(object.chain);
        break;
      case "paint":
        parsed.vertices = parseMeshVertices(requireField(object, "vertices"));
        parsed.bone_influences = parseMeshBoneInfluences(
          requireField(object, "bone_influences"),
          parsed.vertices.length,
        );
        break;
      case "correct":
        parsed.mode = Object.hasOwn(object, "mode")
          ? expectVariant(object.mode, ["smooth", "prune"])
          : "smooth";
        if (Object.hasOwn(object, "vertices")) parsed.vertices = parseMeshVertices(object.vertices);
        parsed.iterations =
          object.iterations === undefined
            ? 1
            : meshInteger(object.iterations, 0, MESH_LIMITS.iterations, "iterations");
        parsed.strength =
          object.strength === undefined ? 0.5 : meshUnit(object.strength, "strength");
        parsed.prune_threshold =
          object.prune_threshold === undefined
            ? 0
            : meshUnit(object.prune_threshold, "prune_threshold");
        parsed.threshold =
          object.threshold === undefined ? 0.1 : meshUnit(object.threshold, "threshold");
        break;
      case "normalize":
        if (Object.hasOwn(object, "vertices")) parsed.vertices = parseMeshVertices(object.vertices);
        break;
      default:
        if (Object.hasOwn(object, "locks")) parsed.locks = parseMeshLocks(object.locks);
        break;
    }
    return parsed;
  }

  /// Row-major alpha coverage for a contour conversion. The mask itself stays
  /// the caller's; only its bounds and cell count are checked here.
  function parseMeshAlpha(value) {
    const alpha = sortMemberKeys(requireObject(value, "AlphaCoverage"));
    rejectUnknownFields(alpha, ["width", "height", "threshold", "grid_step", "coverage"]);
    const width = meshInteger(requireField(alpha, "width"), 1, 65_535, "alpha.width");
    const height = meshInteger(requireField(alpha, "height"), 1, 65_535, "alpha.height");
    if (width * height > MESH_LIMITS.cells) {
      throw new ArgumentError(`alpha.width * alpha.height must be at most ${MESH_LIMITS.cells}`);
    }
    const coverage = expectArray(requireField(alpha, "coverage"));
    if (coverage.length !== width * height) {
      throw new ArgumentError(`alpha.coverage must have ${width * height} entries`);
    }
    const parsed = { width, height, coverage: coverage.map((cell) => meshUnit(cell, "alpha.coverage")) };
    if (Object.hasOwn(alpha, "threshold")) parsed.threshold = meshUnit(alpha.threshold, "alpha.threshold");
    if (Object.hasOwn(alpha, "grid_step")) {
      parsed.grid_step = meshInteger(alpha.grid_step, 1, 65_535, "alpha.grid_step");
    }
    return parsed;
  }

  /// A bounded bone chain, in proximal to distal order.
  function parseMeshChain(value) {
    const listed = expectArray(value);
    if (listed.length === 0) throw new ArgumentError("chain must have at least one entry");
    if (listed.length > MESH_LIMITS.chain) {
      throw new ArgumentError(`chain must have at most ${MESH_LIMITS.chain} entries`);
    }
    return listed.map((entry) => meshId(entry, "chain entry"));
  }

  /// Distinct `u16` mesh vertex indices.
  function parseMeshVertices(value) {
    const listed = expectArray(value);
    if (listed.length === 0) throw new ArgumentError("vertices must have at least one entry");
    if (listed.length > MESH_LIMITS.vertices) {
      throw new ArgumentError(`vertices must have at most ${MESH_LIMITS.vertices} entries`);
    }
    const seen = new Set();
    return listed.map((entry) => {
      const index = meshInteger(entry, 0, 65_535, "vertex");
      if (seen.has(index)) throw new ArgumentError(`duplicate vertex ${index}`);
      seen.add(index);
      return index;
    });
  }

  /// Weight rows parallel to the painted vertices.
  function parseMeshBoneInfluences(value, count) {
    const listed = expectArray(value);
    if (listed.length === 0) throw new ArgumentError("bone_influences must have at least one entry");
    if (listed.length > MESH_LIMITS.bones) {
      throw new ArgumentError(`bone_influences must have at most ${MESH_LIMITS.bones} entries`);
    }
    const seen = new Set();
    return listed.map((entry) => {
      const row = sortMemberKeys(requireObject(entry, "BoneInfluence"));
      rejectUnknownFields(row, ["bone", "weights"]);
      const bone = meshId(requireField(row, "bone"), "bone");
      if (seen.has(bone)) throw new ArgumentError(`duplicate bone ${bone}`);
      seen.add(bone);
      const weights = expectArray(requireField(row, "weights"));
      if (weights.length !== count) {
        throw new ArgumentError(`bone ${bone} has ${weights.length} weights for ${count} vertices`);
      }
      return { bone, weights: weights.map((weight) => meshUnit(weight, `weight for ${bone}`)) };
    });
  }

  /// Persistent `{ bone, vertices }` locks.
  function parseMeshLocks(value) {
    const listed = expectArray(value);
    if (listed.length > MESH_LIMITS.locks) {
      throw new ArgumentError(`locks must have at most ${MESH_LIMITS.locks} entries`);
    }
    const seen = new Set();
    return listed.map((entry) => {
      const lock = sortMemberKeys(requireObject(entry, "MeshWeightLock"));
      rejectUnknownFields(lock, ["bone", "vertices"]);
      const bone = meshId(requireField(lock, "bone"), "bone");
      if (seen.has(bone)) throw new ArgumentError(`duplicate lock bone ${bone}`);
      seen.add(bone);
      return { bone, vertices: parseMeshVertices(requireField(lock, "vertices")) };
    });
  }

  function meshId(value, member) {
    const id = expectString(value);
    if (id.length === 0) throw new ArgumentError(`${member} must not be empty`);
    return id;
  }

  function meshInteger(value, min, max, member) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
      throw new ArgumentError(`${member} must be an integer in ${min}..=${max}`);
    }
    return value;
  }

  function meshUnit(value, member) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new ArgumentError(`${member} must be a number in 0..=1`);
    }
    return value;
  }

  function meshRange(count) {
    return Array.from({ length: count }, (_, index) => index);
  }

  /// The plain document snapshot the workflow reads its indices and node ids
  /// from. Only the selected attachment is walked, never the whole mesh payload.
  function meshDocument() {
    return plainValue(field(parseTree(animator.snapshot_json()), "document"));
  }

  function locateMeshAttachment(document, slotId, attachmentId) {
    const matches = [];
    for (const skin of document.skins ?? []) {
      for (const slot of skin.slots ?? []) {
        if (slot.slot !== slotId) continue;
        for (const attachment of slot.attachments ?? []) {
          if (attachment.id === attachmentId) matches.push(attachment);
        }
      }
    }
    if (matches.length === 0) {
      return {
        error: { code: "unknown_id", message: `unknown attachment ${attachmentId} in slot ${slotId}` },
      };
    }
    if (matches.length > 1) {
      return {
        error: {
          code: "invalid_argument",
          message: `attachment ${attachmentId} is not unique in slot ${slotId}` ,
        },
      };
    }
    return { attachment: matches[0] };
  }

  function meshInfoOf(attachment) {
    const kind = attachment?.kind;
    if (kind === null || typeof kind !== "object") {
      return { kind: "unknown", vertices: 0, triangles: 0, bones: [], lockedCells: 0 };
    }
    if (kind.kind === "mesh") {
      const influences = Array.isArray(kind.bone_influences) ? kind.bone_influences : [];
      const locks = Array.isArray(kind.bone_weight_locks) ? kind.bone_weight_locks : [];
      return {
        kind: "mesh",
        vertices: Array.isArray(kind.vertices) ? kind.vertices.length : 0,
        triangles: Array.isArray(kind.triangles) ? kind.triangles.length : 0,
        bones: influences.map((row) => row.bone),
        lockedCells: locks.reduce((count, row) => count + (Array.isArray(row.vertices) ? row.vertices.length : 0), 0),
      };
    }
    if (kind.kind === "linked_mesh") {
      return { kind: "linked_mesh", source: kind.source, vertices: 0, triangles: 0, bones: [], lockedCells: 0 };
    }
    return { kind: kind.kind ?? "unknown", vertices: 0, triangles: 0, bones: [], lockedCells: 0 };
  }

  /// Count the vertices a conversion would produce by running exactly that
  /// command on a scratch store loaded from the live snapshot. The live store,
  /// its revision and its history are only read.
  function meshConvertedVertexCount(convert, parsed) {
    const shadow = new glue.Animator();
    try {
      const loaded = parseTree(shadow.load_json(JSON.stringify(meshDocument())));
      if (booleanValue(field(loaded, "ok")) !== true) {
        throw new Error("the scratch store could not load the live document");
      }
      const applied = parseTree(
        shadow.apply_command_json(JSON.stringify({ base_revision: 0, command: convert })),
      );
      if (booleanValue(field(applied, "ok")) !== true) {
        throw new Error(plainValue(field(applied, "error"))?.message ?? "the contour conversion was refused");
      }
      const located = locateMeshAttachment(
        plainValue(field(parseTree(shadow.snapshot_json()), "document")),
        parsed.slot,
        parsed.attachment,
      );
      if (located.error !== undefined) {
        throw new Error("the converted attachment could not be read back");
      }
      return meshInfoOf(located.attachment).vertices;
    } finally {
      shadow.free();
    }
  }

  // --- dispatch ------------------------------------------------------------

  const handlers = {
    animator_open: toolOpen,
    animator_inspect: toolInspect,
    animator_apply: toolApply,
    animator_undo: toolUndo,
    animator_redo: toolRedo,
    animator_sample: toolSample,
    animator_analyze: toolAnalyze,
    animator_export: toolExport,
    animator_generate: toolGenerate,
    animator_variants: toolVariants,
    animator_motion: toolMotion,
    animator_checkpoint: toolCheckpoint,
    animator_rig: toolRig,
    animator_mesh: toolMesh,
  };

  return {
    /// Run one tool and return an MCP `CallToolResult`.
    async call(name, args) {
      const handler = handlers[name];
      if (!handler) {
        return toolText(
          failureEnvelope(0, simpleError("invalid_argument", `unknown tool ${name}`)),
          true,
        );
      }
      return handler(args ?? {});
    },
    /// Release the WebAssembly handle owned by this surface.
    async close() {
      animator.free();
    },
    /// Current authoritative revision, for tests and diagnostics.
    revision,
    isLoaded,
  };
}
