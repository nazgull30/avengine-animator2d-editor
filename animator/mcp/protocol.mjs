//! JSON-RPC 2.0 / MCP protocol layer for the local animator stdio server.
//!
//! This module owns framing-independent protocol semantics only: message
//! validation, the `initialize`/`ping`/`tools/list`/`tools/call` dispatch table,
//! the canonical error codes and the tool list advertised for the process. It
//! never touches a document, a socket or a file: every tool call is delegated
//! to a factory object (`{ call, close }`) supplied by `server.mjs`, so the same
//! protocol is exercised by stubs in tests and by the real factory in product.
//!
//! Semantics are parity-critical and mirror the previous server exactly:
//! blank lines and notifications are answered with nothing, a JSON-RPC `id`
//! that is present but `null` still gets a response, `initialize` always
//! answers with a supported revision, and error codes/messages are stable.

/** Server name reported by the MCP `initialize` handshake. */
export const SERVER_NAME = 'avengine-animator-mcp';
/** Server version reported by the MCP `initialize` handshake. */
export const SERVER_VERSION = '1.3.2';
/** Latest MCP protocol revision understood by this server. */
export const LATEST_PROTOCOL_VERSION = '2025-06-18';
/** Protocol revisions this server can negotiate, newest first. */
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]);

/** JSON-RPC error codes used by this server. */
export const ERROR_CODES = Object.freeze({
  parse_error: -32700,
  invalid_request: -32600,
  method_not_found: -32601,
  invalid_params: -32602,
  internal_error: -32603,
});

/** The standalone document tool names, in advertised order. */
export const STANDALONE_TOOL_NAMES = Object.freeze([
  'animator_open',
  'animator_inspect',
  'animator_apply',
  'animator_undo',
  'animator_redo',
  'animator_sample',
  'animator_analyze',
  'animator_export',
  'animator_generate',
]);

/**
 * Additive target tools composed from the legacy document tools.
 *
 * `server.mjs` composes them: one `animator_inspect` snapshot, then a local
 * targeted read or one `animator_apply` `replace_document` at the caller's
 * revision. They are strictly additional names.
 */
export const TARGET_TOOL_NAMES = Object.freeze(['animator_select', 'animator_patch']);

/**
 * Checkpoint tool, advertised after the additive tools.
 *
 * The standalone stdio store owns the snapshots.
 */
export const CHECKPOINT_TOOL_NAMES = Object.freeze(['animator_checkpoint']);

/**
 * Additive IK reach tool, advertised after the checkpoint tool. `server.mjs`
 * composes it from one snapshot, one atomic `replace_document` and one runtime
 * sample, so the owner only sees legacy tool names.
 */
export const REACH_TOOL_NAMES = Object.freeze(['animator_reach']);

/**
 * Additive motion-variant preview tool, advertised after the reach tool.
 * Standalone mode runs the shared Rust runtime through the committed
 * WebAssembly package and never mutates the document.
 */
export const VARIANT_TOOL_NAMES = Object.freeze(['animator_variants']);

/**
 * Additive storyboard planner, advertised after the native preview.
 *
 * The planner itself is one pure Node module: it reads only the clip timeline
 * from tools that already exist (`animator_analyze` summary for duration,
 * looping and motion peaks; `animator_select` for one clip's events), resolves
 * the requested times and layout, and forwards them to `animator_native_preview`,
 * which already owns the local sidecar and asset root, so no preview schema and
 * no document read grows for it.
 */
export const STORYBOARD_TOOL_NAMES = Object.freeze(['animator_storyboard']);

/**
 * Additive synchronized comparison tool.
 *
 * It composes over the same preview owner as the storyboard planner: one
 * `animator_analyze` summary per side for the clip timeline, then one preview
 * call per row with a shared cell size, column count and sample plan. The
 * advertised preview schema does not change, so discovery, compatibility and
 * every existing preview call stay as they were.
 */
export const COMPARISON_TOOL_NAMES = Object.freeze(['animator_compare']);

/**
 * Additive motion tool served by the standalone owner.
 *
 * It resolves anatomical roles from the private document, then either reports
 * the closed template and preset tables, previews one plan or writes one clip
 * as a single `replace_document`. It has no browser counterpart.
 */
export const MOTION_TOOL_NAMES = Object.freeze(['animator_motion']);

/**
 * Additive standalone-only tool names that carry their own owner.
 *
 * `animator_native_preview` renders the private document through the local Rust
 * sidecar, and `animator_motion_library` saves and transfers editable motion
 * snapshots from a file-backed store below the configured project root.
 */
export const STANDALONE_ONLY_TOOL_NAMES = Object.freeze([
  'animator_native_preview',
  'animator_motion_library',
]);

/**
 * Additive standalone filesystem project tool.
 *
 * `animator_project` opens, saves or reports one RON or JSON project file by
 * relative path below the host-configured absolute root in
 * `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT`. The variable is the only opt-in: with
 * it unset the tool answers `project_unavailable` and no file is read or
 * written.
 */
export const PROJECT_TOOL_NAMES = Object.freeze(['animator_project']);

/**
 * Additive standalone PSD import tool.
 *
 * `animator_psd` decodes a project-relative layered PSD without a browser and
 * either previews the document it would build or applies it as one
 * `replace_document` at an explicit `base_revision`, writing the layer PNGs
 * atomically. It sits above the project tool so every path and byte write goes
 * through the same guarded root.
 */
export const PSD_TOOL_NAMES = Object.freeze(['animator_psd']);

/**
 * Additive automatic-rig tool served by the standalone owner.
 *
 * `animator_rig` turns confirmed or inferred landmarks into one editable rig
 * plan through the shared document planner: a read-only preview, or the same
 * plan committed as one revisioned, undoable batch. It has no browser
 * counterpart and writes nothing on a preview, a refusal or a stale revision.
 */
export const RIG_TOOL_NAMES = Object.freeze(['animator_rig']);

/**
 * Additive mesh weight workflow tool served by the standalone owner.
 *
 * `animator_mesh` resolves one selected part and its node ids from the private
 * document, then commits a rigid bind, a contour conversion with chain
 * weights, hand corrections, normalization or persistent locks. A rigid bind
 * keeps every persistently locked cell as it was stored: the target bone gets
 * only the budget those cells leave over, and a locked target cell that holds a
 * different value refuses the batch. A workflow is one revision and one undo
 * step, and an image sprite that only follows its slot bone is never converted.
 * It has no browser counterpart.
 */
export const MESH_TOOL_NAMES = Object.freeze(['animator_mesh']);

/**
 * Additive standalone Review Player HTML export tool.
 *
 * `animator_export_html` composes a versioned interactive live-WASM deck from
 * the current document snapshot or ordered relative project files below the
 * host-configured project root, then atomically publishes one autonomous HTML
 * file. It is standalone-only, has no GIF mode, and leaves the existing
 * `animator_export` JSON/RON behaviour untouched.
 */
export const REVIEW_TOOL_NAMES = Object.freeze(['animator_export_html']);

/** The tool names inherited from the previous server, in advertised order. */
export const LEGACY_TOOL_NAMES = Object.freeze([...STANDALONE_TOOL_NAMES]);

/** Error type for a JSON-RPC error response, carrying its numeric code. */
export class RpcError extends Error {
  /**
   * @param {number} code JSON-RPC error code.
   * @param {string} message Stable human-readable message.
   */
  constructor(code, message) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
  }
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function successResponse(id, result) {
  return JSON.stringify({ jsonrpc: '2.0', id, result });
}

function errorResponse(id, code, message) {
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
}

/**
 * Create one protocol session.
 *
 * @param {object} options Session wiring.
 * @param {ReadonlyArray<{name: string}>} options.tools Complete advertised tool list.
 * @param {(name: string, args: object) => Promise<{content: unknown[], isError?: boolean}>} options.call
 *   Tool dispatcher returning an MCP `CallToolResult`.
 * @returns {{handleLine: (line: string) => Promise<string|null>, isInitialized: () => boolean, toolNames: () => string[]}}
 *   A session whose `handleLine` resolves to one response line, or `null` when
 *   the message needs no answer (blank line, notification).
 */
export function createSession({ tools, call }) {
  if (!Array.isArray(tools)) throw new TypeError('tools must be an array');
  if (typeof call !== 'function') throw new TypeError('call must be a function');
  const advertised = Object.freeze(tools);
  const known = new Set(advertised.map((tool) => tool.name));
  let initialized = false;

  function initialize(params) {
    let object = null;
    if (params === null || params === undefined) {
      object = null;
    } else if (isPlainObject(params)) {
      object = params;
    } else {
      throw new RpcError(
        ERROR_CODES.invalid_params,
        'Invalid params: initialize params must be an object',
      );
    }
    const requested = object?.protocolVersion;
    const version =
      typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : LATEST_PROTOCOL_VERSION;
    initialized = true;
    return {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    };
  }

  async function toolsCall(params) {
    if (!isPlainObject(params)) {
      throw new RpcError(
        ERROR_CODES.invalid_params,
        'Invalid params: tools/call params must be an object',
      );
    }
    const name = params.name;
    if (typeof name !== 'string') {
      throw new RpcError(ERROR_CODES.invalid_params, 'Invalid params: tool name is required');
    }
    if (!known.has(name)) {
      throw new RpcError(ERROR_CODES.invalid_params, `Unknown tool: ${name}`);
    }
    let args;
    if (!Object.hasOwn(params, 'arguments') || params.arguments === null) {
      args = {};
    } else if (isPlainObject(params.arguments)) {
      args = params.arguments;
    } else {
      throw new RpcError(ERROR_CODES.invalid_params, 'Invalid params: arguments must be an object');
    }
    const outcome = await call(name, args);
    if (!isPlainObject(outcome) || !Array.isArray(outcome.content)) {
      throw new RpcError(
        ERROR_CODES.internal_error,
        `Internal error: ${name} returned no content items`,
      );
    }
    return {
      content: outcome.content,
      isError: outcome.isError === true,
    };
  }

  async function dispatch(method, params) {
    switch (method) {
      case 'initialize':
        return initialize(params);
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: advertised };
      case 'tools/call':
        return toolsCall(params);
      default:
        throw new RpcError(ERROR_CODES.method_not_found, `Method not found: ${method}`);
    }
  }

  /**
   * Process one newline-delimited JSON-RPC message.
   *
   * @param {string} line One request line without its trailing newline.
   * @returns {Promise<string|null>} One response line, or `null` for silence.
   */
  async function handleLine(line) {
    const trimmed = String(line).trim();
    if (trimmed.length === 0) return null;

    let value;
    try {
      value = JSON.parse(trimmed);
    } catch (error) {
      return errorResponse(null, ERROR_CODES.parse_error, `Parse error: ${error.message}`);
    }
    if (!isPlainObject(value)) {
      return errorResponse(
        null,
        ERROR_CODES.invalid_request,
        'Invalid Request: expected a JSON object',
      );
    }

    const hasId = Object.hasOwn(value, 'id');
    const id = value.id;
    if (hasId && !(typeof id === 'string' || typeof id === 'number' || id === null)) {
      return errorResponse(
        null,
        ERROR_CODES.invalid_request,
        'Invalid Request: id must be a string, number or null',
      );
    }
    const isNotification = !hasId;
    if (value.jsonrpc !== '2.0') {
      if (isNotification) return null;
      return errorResponse(
        hasId ? id : null,
        ERROR_CODES.invalid_request,
        'Invalid Request: jsonrpc must be "2.0"',
      );
    }
    if (typeof value.method !== 'string') {
      if (isNotification) return null;
      return errorResponse(hasId ? id : null, ERROR_CODES.invalid_request, 'Invalid Request: method must be a string');
    }
    const method = value.method;
    if (isNotification) {
      if (method === 'notifications/initialized' || method === 'initialized') {
        initialized = true;
      }
      return null;
    }

    const idValue = hasId ? id : null;
    const params = Object.hasOwn(value, 'params') ? value.params : null;
    try {
      const result = await dispatch(method, params);
      return successResponse(idValue, result);
    } catch (error) {
      if (error instanceof RpcError) {
        return errorResponse(idValue, error.code, error.message);
      }
      const message = error instanceof Error ? error.message : String(error);
      return errorResponse(idValue, ERROR_CODES.internal_error, `Internal error: ${message}`);
    }
  }

  return {
    handleLine,
    isInitialized: () => initialized,
    toolNames: () => advertised.map((tool) => tool.name),
  };
}
