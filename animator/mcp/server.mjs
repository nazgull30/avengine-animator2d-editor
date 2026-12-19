#!/usr/bin/env node
//! Local newline-delimited MCP stdio server for the animator editor.
//!
//! `node server.mjs` speaks JSON-RPC 2.0 on stdin/stdout and nothing else:
//! stdout carries response lines only, diagnostics go to stderr. The document
//! owner is injected, not imported statically — `createStandalone()` from
//! `standalone.mjs` in standalone mode, or `createBridge()` from `bridge.mjs`
//! when `AVENGINE_ANIMATOR_MCP_BRIDGE=1`. Both factories resolve to
//! `{ call(name, args), close() }`, so this entry point stays independent of
//! the document store, the browser bridge and any Rust binary.
//!
//! Environment:
//! - `AVENGINE_ANIMATOR_MCP_BRIDGE` (`1` enables bridge mode; empty or `0`
//!   keeps standalone; any other value fails startup like the previous server).
//! - `AVENGINE_ANIMATOR_MCP_BRIDGE_*` configuration is read by the bridge
//!   factory itself; the secret is only ever used to redact output.
//! - `AVENGINE_ANIMATOR_MCP_MAX_REQUEST_BYTES` is the only optional setting
//!   this module adds: it sets the per-request bound, and unset or `0` leaves
//!   requests unbounded, which is the parity default. There is no override for
//!   the factory module; tests import `main` and inject a stub owner through
//!   the `factory` option, or run the fixture wrapper in `tests/`.

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  createSession,
  redactSecrets,
  REACH_TOOL_NAMES,
  SERVER_NAME,
  TARGET_TOOL_NAMES,
} from './protocol.mjs';
import {
  ReachError,
  REACH_TOOL_NAME,
  buildReachEdit,
  evaluateReachSample,
  parseReachArguments,
  pointInLocalFrame,
  sampleNodeWorld,
  validateReachDocument,
} from './reach.mjs';
import { runStdio } from './protocol-stdio.mjs';
import { TargetsError, patchTargets, selectTargets } from './targets.mjs';
import { composeScope } from './scope.mjs';
import { composeNativePreview } from './native-preview.mjs';
import { composeStoryboard } from './storyboard.mjs';
import { composeComparison } from './comparison.mjs';
import { composeAssets } from './assets.mjs';
import { composeMotionLibrary } from './motion-library.mjs';
import { composeProject } from './project.mjs';

/** Advertised tool definitions, with mode-only entries last. */
export const tools = JSON.parse(readFileSync(new URL('./tools.json', import.meta.url), 'utf8'));

const FACTORY_MODULES = {
  standalone: './standalone.mjs',
  bridge: './bridge.mjs',
};

const BRIDGE_MODE_ERROR = 'AVENGINE_ANIMATOR_MCP_BRIDGE must be 1 to enable WebSocket bridge mode';

/**
 * Decide the transport mode from the environment.
 *
 * @param {Record<string, string|undefined>} env Environment variables.
 * @returns {{mode: 'standalone'|'bridge', error: null|string}} Selected mode or a startup error.
 */
export function resolveMode(env) {
  const raw = env.AVENGINE_ANIMATOR_MCP_BRIDGE;
  if (raw === undefined || raw === '' || raw === '0') return { mode: 'standalone', error: null };
  if (raw === '1') return { mode: 'bridge', error: null };
  return { mode: 'standalone', error: BRIDGE_MODE_ERROR };
}

function parseRequestBound(env) {
  const raw = env.AVENGINE_ANIMATOR_MCP_MAX_REQUEST_BYTES;
  if (raw === undefined || raw === '') return 0;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('AVENGINE_ANIMATOR_MCP_MAX_REQUEST_BYTES must be a non-negative integer');
  }
  return value;
}

/**
 * Resolve the injected document owner for one mode.
 *
 * The module is fixed by the mode; no environment variable can redirect it, so
 * a product process can only ever load `standalone.mjs` or `bridge.mjs`.
 *
 * @param {object} options Resolution options.
 * @param {'standalone'|'bridge'} options.mode Transport mode.
 * @returns {Promise<{call: Function, close?: Function}>} Ready factory object.
 */
export async function createFactory({ mode }) {
  const specifier = FACTORY_MODULES[mode];
  const url = new URL(specifier, import.meta.url).href;
  let module;
  try {
    module = await import(url);
  } catch (error) {
    throw new Error(`${mode} factory module ${specifier} could not be loaded: ${error.message}`);
  }
  const factory = mode === 'bridge' ? module.createBridge : module.createStandalone;
  if (typeof factory !== 'function') {
    const expected = mode === 'bridge' ? 'createBridge' : 'createStandalone';
    throw new Error(`${specifier} does not export ${expected}()`);
  }
  const created = await factory();
  if (created === null || typeof created !== 'object' || typeof created.call !== 'function') {
    throw new Error(`${specifier} ${expected}() must resolve to { call, close }`);
  }
  return created;
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Wrap one document owner so the two additive target tools are live.
 *
 * `animator_select` and `animator_patch` are composed here, not implemented by
 * a transport: the wrapper takes exactly one `animator_inspect`
 * `mode=snapshot` read, computes the new document with the pure helpers in
 * `targets.mjs`, and applies it as exactly one `animator_apply`
 * `replace_document` at the caller's `base_revision`. A refused operation or a
 * refused store command therefore writes nothing, and a stale
 * `base_revision` is reported instead of overwriting a newer document.
 *
 * Every call is serialized through one queue. That keeps a composed sequence
 * (read, then write) indivisible: no other tool call can land between the two
 * halves, and the bridge never has two requests pending, so a replaced peer or
 * a second tab cannot interleave with a sequence it did not start. Legacy
 * tools are still forwarded to the owner unchanged — same name, same
 * arguments, same result.
 *
 * @param {{call: Function, close?: Function}} owner Injected document owner.
 * @returns {{call: (name: string, args: object) => Promise<object>, close?: Function}}
 *   Owner plus the two composed tools.
 */
export function composeTargets(owner) {
  if (owner === null || typeof owner !== 'object' || typeof owner.call !== 'function') {
    throw new TypeError('composeTargets(owner) requires an owner with { call }');
  }
  const composed = [...TARGET_TOOL_NAMES, ...REACH_TOOL_NAMES];
  let tail = Promise.resolve();

  function serialize(task) {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function textResult(text, isError) {
    return { content: [{ type: 'text', text }], isError: isError === true };
  }

  function fail(body) {
    return textResult(JSON.stringify({ ok: false, ...body }), true);
  }

  function succeed(body) {
    return textResult(JSON.stringify({ ok: true, ...body }), false);
  }

  /** Parse the JSON text of one CallToolResult, or `null` when it is not JSON. */
  function envelopeOf(result) {
    if (!isPlainObject(result) || !Array.isArray(result.content)) return null;
    const first = result.content[0];
    if (!isPlainObject(first) || typeof first.text !== 'string') return null;
    try {
      const parsed = JSON.parse(first.text);
      return isPlainObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  /** Re-emit a store failure compactly, keeping its code and revision. */
  function failFromEnvelope(envelope, fallbackCode, fallbackMessage) {
    const revision = envelope?.revision;
    const error = isPlainObject(envelope?.error)
      ? envelope.error
      : { code: fallbackCode, message: fallbackMessage };
    const body = isPlainObject(error) ? error : { message: String(error) };
    return fail({
      ...(Number.isSafeInteger(revision) ? { revision } : {}),
      error: body,
    });
  }

  function invalid(message, path) {
    return fail({ error: { code: 'invalid_argument', message, ...(path ? { path } : {}) } });
  }

  /**
   * Validate the argument object of one composed tool.
   *
   * @param {string} name Composed tool name.
   * @param {unknown} args Arguments from `tools/call`.
   * @returns {{base_revision: number|null, rest: object}|{error: object}}
   */
  function parseArgs(name, args) {
    if (!isPlainObject(args)) return { error: invalid('arguments must be an object') };
    const patch = name === 'animator_patch';
    // The composed select surface mirrors the query fields `targets.mjs`
    // accepts: target filters plus the mesh weight page fields.
    const allowed = patch
      ? ['base_revision', 'operations']
      : [
          'attachment',
          'base_revision',
          'clip',
          'cursor',
          'ids',
          'kinds',
          'limit',
          'role',
          'slot',
          'tag',
          'vertices',
        ];
    for (const key of Object.keys(args)) {
      if (!allowed.includes(key)) {
        return {
          error: invalid(`unknown argument ${key}; allowed: ${allowed.join(', ')}`, `arguments.${key}`),
        };
      }
    }
    let baseRevision = null;
    if (Object.hasOwn(args, 'base_revision') && args.base_revision !== null && args.base_revision !== undefined) {
      const value = args.base_revision;
      if (!Number.isSafeInteger(value) || value < 0) {
        return { error: invalid('base_revision must be a non-negative integer', 'arguments.base_revision') };
      }
      baseRevision = value;
    } else if (patch) {
      return { error: invalid('base_revision is required', 'arguments.base_revision') };
    }
    const rest = {};
    for (const key of allowed) {
      if (key === 'base_revision') continue;
      if (Object.hasOwn(args, key) && args[key] !== undefined) rest[key] = args[key];
    }
    return { base_revision: baseRevision, rest };
  }

  /** One inspect snapshot: the store's document plus the revision it was read at. */
  async function snapshot() {
    const result = await owner.call('animator_inspect', { mode: 'snapshot' });
    const envelope = envelopeOf(result);
    if (result?.isError === true || envelope === null || envelope.ok !== true) {
      return { failure: failFromEnvelope(envelope, 'internal_error', 'animator_inspect returned no snapshot') };
    }
    if (!Number.isSafeInteger(envelope.revision) || !isPlainObject(envelope.document)) {
      return {
        failure: fail({
          error: {
            code: 'internal_error',
            message: 'animator_inspect returned no document or revision',
          },
        }),
      };
    }
    return { revision: envelope.revision, document: envelope.document };
  }

  function helperFailure(error, revision) {
    if (!(error instanceof TargetsError) && !(error instanceof ReachError)) throw error;
    const body = {
      code: typeof error.code === 'string' ? error.code : 'invalid_argument',
      message: error instanceof Error ? error.message : String(error),
    };
    if (isPlainObject(error.details)) body.details = error.details;
    if (typeof error.path === 'string') body.path = error.path;
    return fail({ ...(Number.isSafeInteger(revision) ? { revision } : {}), error: body });
  }

  async function selectCall(parsed) {
    const read = await snapshot();
    if (read.failure !== undefined) return read.failure;
    const { revision, document } = read;
    if (parsed.base_revision !== null && parsed.base_revision !== revision) {
      return fail({
        revision,
        error: {
          code: 'revision_conflict',
          message: `base_revision ${parsed.base_revision} is not the current revision ${revision}`,
          expected: revision,
          actual: parsed.base_revision,
        },
      });
    }
    let selection;
    try {
      selection = selectTargets(document, parsed.rest, { revision });
    } catch (error) {
      return helperFailure(error, revision);
    }
    const { ok: _ok, ...rest } = selection;
    return succeed({ revision, ...rest });
  }

  async function patchCall(parsed) {
    const read = await snapshot();
    if (read.failure !== undefined) return read.failure;
    const { revision, document } = read;
    if (parsed.base_revision !== revision) {
      return fail({
        revision,
        error: {
          code: 'revision_conflict',
          message: `base_revision ${parsed.base_revision} is not the current revision ${revision}`,
          expected: revision,
          actual: parsed.base_revision,
        },
      });
    }
    if (!Array.isArray(parsed.rest.operations)) {
      return invalid('operations must be an array', 'arguments.operations');
    }
    let patch;
    try {
      patch = patchTargets(document, parsed.rest.operations);
    } catch (error) {
      return helperFailure(error, revision);
    }
    const applied = await owner.call('animator_apply', {
      base_revision: revision,
      command: { type: 'replace_document', document: patch.document },
    });
    const envelope = envelopeOf(applied);
    if (applied?.isError === true || envelope === null || envelope.ok !== true) {
      return failFromEnvelope(envelope, 'internal_error', 'animator_apply returned no result');
    }
    return succeed({
      revision: Number.isSafeInteger(envelope.revision) ? envelope.revision : revision + 1,
      base_revision: revision,
      applied: patch.applied,
      counts: patch.counts,
    });
  }

  async function reachCall(args) {
    let parsed;
    try {
      parsed = parseReachArguments(args);
    } catch (error) {
      if (error instanceof ReachError) return helperFailure(error);
      throw error;
    }
    const read = await snapshot();
    if (read.failure !== undefined) return read.failure;
    const { revision, document } = read;
    if (parsed.base_revision !== revision) {
      return fail({
        revision,
        error: {
          code: 'revision_conflict',
          message: `base_revision ${parsed.base_revision} is not the current revision ${revision}`,
          expected: revision,
          actual: parsed.base_revision,
        },
      });
    }
    let edit;
    try {
      const validated = validateReachDocument(document, parsed);
      const preSample = await owner.call('animator_sample', {
        clip: parsed.clip,
        pose: parsed.pose,
        skin: parsed.skin,
        time_s: parsed.time_s,
        nodes: [validated.root.id],
      });
      const preEnvelope = envelopeOf(preSample);
      if (preSample?.isError === true || preEnvelope === null || preEnvelope.ok !== true) {
        return failFromEnvelope(preEnvelope, 'sample_error', 'animator_sample returned no result');
      }
      const rootLocal = pointInLocalFrame(
        sampleNodeWorld(preEnvelope.sample, validated.root.id),
        parsed.target,
      );
      edit = buildReachEdit(document, parsed, validated, rootLocal);
    } catch (error) {
      if (error instanceof ReachError) return helperFailure(error, revision);
      throw error;
    }
    const applied = await owner.call('animator_apply', {
      base_revision: revision,
      command: { type: 'replace_document', document: edit.document },
    });
    const appliedEnvelope = envelopeOf(applied);
    if (applied?.isError === true || appliedEnvelope === null || appliedEnvelope.ok !== true) {
      return failFromEnvelope(appliedEnvelope, 'internal_error', 'animator_apply returned no result');
    }
    const nextRevision = Number.isSafeInteger(appliedEnvelope.revision)
      ? appliedEnvelope.revision
      : revision + 1;
    const sampled = await owner.call('animator_sample', {
      clip: parsed.clip,
      pose: parsed.pose,
      skin: parsed.skin,
      time_s: parsed.time_s,
      nodes: [edit.node],
    });
    const sampleEnvelope = envelopeOf(sampled);
    if (sampled?.isError === true || sampleEnvelope === null || sampleEnvelope.ok !== true) {
      return failFromEnvelope(sampleEnvelope, 'sample_error', 'animator_sample returned no result');
    }
    let outcome;
    try {
      outcome = evaluateReachSample(sampleEnvelope.sample, parsed, edit);
    } catch (error) {
      if (error instanceof ReachError) return helperFailure(error, nextRevision);
      throw error;
    }
    return succeed({
      revision: nextRevision,
      base_revision: revision,
      constraint: edit.constraint,
      target_node: edit.target_node,
      node: edit.node,
      ...outcome,
      tolerance: parsed.tolerance,
      iterations: parsed.iterations,
    });
  }

  return {
    async call(name, args) {
      if (!composed.includes(name)) return serialize(() => owner.call(name, args));
      if (name === REACH_TOOL_NAME) {
        return serialize(() => reachCall(args ?? {}));
      }
      return serialize(async () => {
        const parsed = parseArgs(name, args ?? {});
        if (parsed.error !== undefined) return parsed.error;
        return name === 'animator_patch' ? patchCall(parsed) : selectCall(parsed);
      });
    },
    ...(typeof owner.close === 'function'
      ? { close: (...closeArgs) => owner.close(...closeArgs) }
      : {}),
  };
}

/**
 * Route every stderr write through the secret filter.
 *
 * The bridge factory reports its own discovery/status lines, so the guard sits
 * on the stream rather than on this module's own messages.
 *
 * @param {object} stderr Writable stderr stream.
 * @param {string[]} secrets Values that must never be printed.
 * @returns {() => void} Restores the original writer.
 */
function guardStderr(stderr, secrets) {
  if (secrets.length === 0 || typeof stderr.write !== 'function') return () => {};
  const original = stderr.write.bind(stderr);
  stderr.write = (chunk, encoding, callback) =>
    original(redactSecrets(String(chunk), secrets), encoding, callback);
  return () => {
    stderr.write = original;
  };
}

/**
 * Run one MCP session until stdin reaches EOF.
 *
 * @param {object} [options] Run wiring, all injectable for tests.
 * @param {Record<string, string|undefined>} [options.env] Environment variables.
 * @param {AsyncIterable<Uint8Array>} [options.stdin] Request byte source.
 * @param {object} [options.stdout] Response sink.
 * @param {object} [options.stderr] Diagnostic sink.
 * @param {object} [options.factory] Pre-built owner, skipping module resolution.
 * @param {number} [options.maxRequestBytes] Per-request byte bound; overrides the environment.
 * @returns {Promise<number>} Process exit code.
 */
export async function main({
  env = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  factory,
  maxRequestBytes,
} = {}) {
  const secrets = [env.AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET].filter(
    (value) => typeof value === 'string' && value.length > 0,
  );
  const restore = guardStderr(stderr, secrets);
  const fail = (message) => {
    stderr.write(`${SERVER_NAME}: ${redactSecrets(message, secrets)}\n`);
    return 1;
  };
  let owner = factory;
  try {
    const { mode, error } = resolveMode(env);
    if (error !== null) return fail(error);
    let bound = maxRequestBytes;
    if (bound === undefined) {
      try {
        bound = parseRequestBound(env);
      } catch (error) {
        return fail(error.message);
      }
    }
    if (owner === undefined) {
      try {
        owner = await createFactory({ mode });
      } catch (error) {
        return fail(error.message);
      }
    }
    // The additive target tools are composed here, above the transport: the
    // owner below still sees only the legacy document tools.
    // Note paging, the authorized-layer gate and the strict scoped-editing
    // policy sit closest to the owner, so a composed `replace_document` patch is
    // refused there instead of being re-authorized as a scoped edit; the
    // additive target tools are then composed above them.
    owner = composeScope(owner, { mode, env });
    owner = composeTargets(owner);
    // The standalone native preview is composed above the private store: bridge
    // mode passes through so the connected editor keeps `animator_preview`.
    owner = composeNativePreview(owner, { mode, env });
    // The standalone motion library is composed above the same document tools:
    // a save exports the RON text at the caller's revision and a transfer
    // inserts the retargeted clip as one `replace_document` at that same
    // revision, so the store and its undo history are the only writers. Bridge
    // mode passes through and keeps the editor's `animator_library`.
    owner = composeMotionLibrary(owner, { mode, env });
    // The storyboard planner sits above both preview owners: it reads clip
    // metadata through the tools underneath, then forwards the resolved times
    // and layout to whichever preview tool this mode already owns.
    owner = composeStoryboard(owner, { mode });
    // The comparison planner sits above both preview owners too: it reads each
    // side's clip timeline through the tools underneath, then forwards one
    // synchronized plan per row to whichever preview tool this mode owns.
    owner = composeComparison(owner, { mode });
    // The opt-in filesystem project tool reads and writes one file below the
    // host-configured allowed root and delegates every document operation to the
    // owner below. The standalone asset tool sits above it so it can read that
    // project context through `animator_project`. Both pass through in bridge
    // mode, where the connected editor owns its project and image registry.
    owner = composeProject(owner, { mode, env });
    owner = composeAssets(owner, { mode });
    const session = createSession({
      tools,
      call: (name, args) => owner.call(name, args),
      bridge: mode === 'bridge',
      secrets,
    });
    try {
      await runStdio({ input: stdin, output: stdout, session, maxRequestBytes: bound });
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
    return 0;
  } finally {
    try {
      if (owner !== undefined && typeof owner.close === 'function') {
        try {
          await owner.close();
        } catch (error) {
          stderr.write(
            `${SERVER_NAME}: close failed: ${redactSecrets(
              error instanceof Error ? error.message : String(error),
              secrets,
            )}\n`,
          );
        }
      }
    } finally {
      restore();
    }
  }
}

/**
 * Decide whether this module is the process entry point.
 *
 * `import.meta.url` already holds the real path: Node resolves symlinks when it
 * loads a module, while `process.argv[1]` keeps the path the caller typed. A
 * symlinked directory therefore makes a direct run look like a plain import and
 * the server silently does nothing — macOS maps `/var` to `/private/var`, so
 * everything spawned from a temporary directory hits exactly that. Both sides
 * are resolved instead, and an absent or unreadable entry path is never a
 * direct run, so `node -e`, a REPL and an ordinary `import` stay inert.
 *
 * @param {string|undefined} [argv1] Entry path as received in `process.argv[1]`.
 * @param {string} [moduleUrl] This module's URL, overridable for tests.
 * @returns {boolean} True when the process was started as `node <this file>`.
 */
export function isDirectInvocation(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (typeof argv1 !== 'string' || argv1.length === 0) return false;
  let modulePath;
  try {
    modulePath = fileURLToPath(moduleUrl);
  } catch {
    return false;
  }
  const resolve = (value) => {
    try {
      return realpathSync(value);
    } catch {
      return null;
    }
  };
  const entry = resolve(argv1);
  return entry !== null && entry === resolve(modulePath);
}

if (isDirectInvocation()) {
  process.exitCode = await main();
}
