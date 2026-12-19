//! JSON-RPC 2.0 / MCP protocol layer for the local animator stdio server.
//!
//! This module owns framing-independent protocol semantics only: message
//! validation, the `initialize`/`ping`/`tools/list`/`tools/call` dispatch table,
//! the canonical error codes and the tool list advertised per mode. It never
//! touches a document, a socket or a file: every tool call is delegated to a
//! factory object (`{ call, close }`) supplied by `server.mjs`, so the same
//! protocol is exercised by stubs in tests and by the real factory in product.
//!
//! Semantics are parity-critical and mirror the previous server exactly:
//! blank lines and notifications are answered with nothing, a JSON-RPC `id`
//! that is present but `null` still gets a response, `initialize` always
//! answers with a supported revision, and error codes/messages are stable.

/** Server name reported by the MCP `initialize` handshake. */
export const SERVER_NAME = 'avengine-animator-mcp';
/** Server version reported by the MCP `initialize` handshake. */
export const SERVER_VERSION = '1.0.1';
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

/**
 * Tool names that only exist while the process is backed by the browser
 * bridge: the two transport tools of the previous server, then the additive
 * live-view, library and stage-screenshot tools. Standalone stdio mode
 * never advertises or accepts them, and the mode split stays a name list so a
 * further bridge-only tool is a name addition rather than a change to the
 * filtering rule. `animator_assets` is deliberately absent: it is live in both
 * modes with one compatible schema, where bridge mode serves the browser
 * registry and standalone mode serves guarded project files.
 */
export const BRIDGE_ONLY_TOOL_NAMES = Object.freeze([
  'animator_preview',
  'animator_export_video',
  'animator_view',
  'animator_library',
  'animator_screenshot',
]);

/**
 * Additive tool names served only by the standalone owner.
 *
 * `animator_native_preview` renders the private document through the local
 * Rust sidecar, so there is no live editor owner to forward it to.
 * `animator_motion_library` saves and transfers editable motion snapshots from
 * a file-backed store below the configured project root, while a connected
 * editor keeps browser-local motions behind its own `animator_library`; the two
 * stores are unrelated, so neither name may be advertised in the other mode.
 * Bridge mode keeps the browser-backed `animator_preview` and
 * `animator_library` and never advertises these names; standalone mode
 * advertises the private pair, so an agent discovers exactly what its session
 * can serve.
 */
export const STANDALONE_ONLY_TOOL_NAMES = Object.freeze([
  'animator_native_preview',
  'animator_motion_library',
]);

/**
 * Additive parametric motion tool served only by the standalone owner.
 *
 * It resolves anatomical roles from the private document, then either reports
 * the closed template and preset tables, previews one plan or writes one clip
 * as a single `replace_document`. There is no browser counterpart: the bridge
 * session keeps `animator_generate` for the procedural generators it already
 * forwards, so this name is never advertised in bridge mode.
 */
export const MOTION_TOOL_NAMES = Object.freeze(['animator_motion']);

/** The bridge-only names the previous server already advertised. */
export const PREVIOUS_BRIDGE_TOOL_NAMES = Object.freeze(BRIDGE_ONLY_TOOL_NAMES.slice(0, 2));

/** Additive bridge-only names introduced after the previous server. */
export const ADDITIVE_BRIDGE_TOOL_NAMES = Object.freeze(
  BRIDGE_ONLY_TOOL_NAMES.filter((name) => !PREVIOUS_BRIDGE_TOOL_NAMES.includes(name)),
);

/** The standalone tool names, in advertised order. */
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
 * Additive tools present in both modes.
 *
 * `server.mjs` composes them from the legacy document tools: one
 * `animator_inspect` snapshot, then a local targeted read or one
 * `animator_apply` `replace_document` at the caller's revision. They are
 * strictly additional names — the nine standalone names above and the bridge-only
 * names below are unchanged, which is what keeps the legacy `tools/list`
 * projection byte-comparable with the previous server.
 */
export const TARGET_TOOL_NAMES = Object.freeze(['animator_select', 'animator_patch']);

/**
 * Checkpoint tools present in both modes, advertised after the additive tools.
 *
 * The name is shared, the owner is not: standalone stdio snapshots the MCP
 * process's own document store, while bridge mode forwards the call to the
 * connected editor, which keeps one isolated snapshot namespace per loaded
 * document. The advertised schema is identical, so discovery stays mode-neutral.
 * The actions are not folded into `animator_undo` or `animator_redo`: those are
 * legacy parity names whose schemas must stay byte-identical to the previous
 * server, and both remain advertised in bridge mode, so a checkpoint action on
 * either would change a shared legacy schema.
 */
export const CHECKPOINT_TOOL_NAMES = Object.freeze(['animator_checkpoint']);

/**
 * Additive IK reach tool present in both modes, advertised after the checkpoint
 * tool. `server.mjs` composes it from one snapshot, one atomic `replace_document`
 * and one runtime sample, so both owners only see legacy tool names.
 */
export const REACH_TOOL_NAMES = Object.freeze(['animator_reach']);

/**
 * Additive motion-variant preview tool present in both modes, advertised
 * after the reach tool. Standalone mode runs the shared Rust runtime through
 * the committed WebAssembly package; bridge mode asks the connected editor's
 * session, so both owners expose the same deterministic preview and neither
 * mutates the document.
 */
export const VARIANT_TOOL_NAMES = Object.freeze(['animator_variants']);

/**
 * Additive storyboard planner present in both modes, advertised after the
 * standalone-only native preview.
 *
 * The planner itself is one pure Node module: it reads only the clip timeline
 * from tools that already exist (`animator_analyze` summary for duration,
 * looping and motion peaks; `animator_select` for one clip's events), resolves
 * the requested times and layout, and forwards them to whichever preview tool
 * this mode already owns — `animator_preview` in the editor and
 * `animator_native_preview` over the private store — so no preview schema and
 * no document read grows for it.
 */
export const STORYBOARD_TOOL_NAMES = Object.freeze(['animator_storyboard']);

/**
 * Additive synchronized comparison tool present in both modes.
 *
 * It composes over the same preview owners as the storyboard planner: one
 * `animator_analyze` summary per side for the clip timeline, then one preview
 * call per row with a shared cell size, column count and sample plan. The
 * advertised preview schemas do not change, so discovery, compatibility and
 * every existing preview call stay as they were.
 */
export const COMPARISON_TOOL_NAMES = Object.freeze(['animator_compare']);

/**
 * Additive standalone-only filesystem project tool.
 *
 * `animator_project` opens, saves or reports one RON or JSON project file by
 * relative path below the host-configured absolute root in
 * `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT`. The variable is the only opt-in: with
 * it unset the tool answers `project_unavailable` and no file is read or
 * written. Bridge mode never advertises the name, because a connected editor
 * owns its own project and there is no document store below the bridge to
 * open a file into.
 */
export const PROJECT_TOOL_NAMES = Object.freeze(['animator_project']);

/** The tool names inherited from the previous server, in advertised order. */
export const LEGACY_TOOL_NAMES = Object.freeze([
  ...STANDALONE_TOOL_NAMES,
  ...PREVIOUS_BRIDGE_TOOL_NAMES,
]);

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

/**
 * Replace every occurrence of the given secrets in `text`.
 *
 * Diagnostics and error messages must never carry the bridge secret or any
 * other configured token, so every string that leaves this module or reaches
 * stderr passes through this filter first.
 *
 * @param {string} text Arbitrary diagnostic text.
 * @param {Iterable<string>} secrets Values to remove; empty/undefined entries are ignored.
 * @returns {string} Text with every non-empty secret replaced by `[redacted]`.
 */
export function redactSecrets(text, secrets = []) {
  let result = String(text);
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length === 0) continue;
    result = result.split(secret).join('[redacted]');
  }
  return result;
}

/**
 * Tool definitions advertised for one mode.
 *
 * `tools.json` lists all twenty-six tools in ten blocks: the nine legacy
 * standalone names, the two additive target tools, the checkpoint tool, the
 * additive reach tool, the additive motion-variant preview tool, the two
 * standalone-only names (native preview and motion library), the parametric
 * motion tool, the storyboard planner, the synchronized comparison planner, the
 * standalone-only project file tool, then the bridge-only entries last: eleven
 * blocks in all. Standalone mode filters the bridge-only names; bridge mode
 * filters the standalone-only names, so the two target tools,
 * `animator_checkpoint`, `animator_reach`, `animator_variants`,
 * `animator_storyboard`, `animator_compare` and the shared `animator_assets`
 * are live in both modes, `animator_native_preview`, `animator_motion_library`,
 * `animator_motion` and `animator_project` are live only in standalone, and
 * `animator_view`, `animator_library` and `animator_screenshot` stay
 * bridge-only. The checkpoint, reach, variant, native preview, motion library,
 * parametric motion, storyboard, comparison and project schemas are one
 * definition per owner, so their costs are budgeted on their own rather than
 * folded into either mode's ceiling. `animator_assets` has one compatible
 * schema whose `oneOf` branches dispatch by mode: bridge branches carry
 * `revision` and `state`, standalone branches carry `base_revision` and
 * project paths.
 *
 * @param {ReadonlyArray<{name: string}>} tools Complete advertised tool list.
 * @param {boolean} bridge Whether this process is backed by the browser bridge.
 * @returns {ReadonlyArray<{name: string}>} Tool definitions for the mode.
 */
export function toolsForMode(tools, bridge) {
  if (bridge) {
    return tools.filter(
      (tool) =>
        !STANDALONE_ONLY_TOOL_NAMES.includes(tool.name) &&
        !MOTION_TOOL_NAMES.includes(tool.name) &&
        !PROJECT_TOOL_NAMES.includes(tool.name),
    );
  }
  return tools.filter((tool) => !BRIDGE_ONLY_TOOL_NAMES.includes(tool.name));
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
 * @param {boolean} [options.bridge=false] Whether the bridge-only tools are live.
 * @param {string[]} [options.secrets=[]] Values that must never reach a response.
 * @returns {{handleLine: (line: string) => Promise<string|null>, isInitialized: () => boolean, isBridge: () => boolean, toolNames: () => string[]}}
 *   A session whose `handleLine` resolves to one response line, or `null` when
 *   the message needs no answer (blank line, notification).
 */
export function createSession({ tools, call, bridge = false, secrets = [] }) {
  if (!Array.isArray(tools)) throw new TypeError('tools must be an array');
  if (typeof call !== 'function') throw new TypeError('call must be a function');
  const advertised = Object.freeze(toolsForMode(tools, bridge));
  const known = new Set(advertised.map((tool) => tool.name));
  let initialized = false;

  function scrub(text) {
    return redactSecrets(text, secrets);
  }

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
      return errorResponse(
        null,
        ERROR_CODES.parse_error,
        scrub(`Parse error: ${error.message}`),
      );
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
        return errorResponse(idValue, error.code, scrub(error.message));
      }
      // A transport error may carry its own JSON-RPC code; the bridge's
      // `BridgeError` does (`-32603`) and its message is already the reference
      // text, so it must reach the client unwrapped and un-prefixed.
      if (typeof error?.rpcCode === 'number') {
        return errorResponse(idValue, error.rpcCode, scrub(error.message));
      }
      const message = error instanceof Error ? error.message : String(error);
      return errorResponse(idValue, ERROR_CODES.internal_error, scrub(`Internal error: ${message}`));
    }
  }

  return {
    handleLine,
    isInitialized: () => initialized,
    isBridge: () => bridge,
    toolNames: () => advertised.map((tool) => tool.name),
  };
}
