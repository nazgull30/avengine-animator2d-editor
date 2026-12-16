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

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { createSession, redactSecrets, SERVER_NAME } from './protocol.mjs';
import { runStdio } from './protocol-stdio.mjs';

/** Advertised tool definitions, all eleven with the bridge-only ones last. */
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

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  process.exitCode = await main();
}
