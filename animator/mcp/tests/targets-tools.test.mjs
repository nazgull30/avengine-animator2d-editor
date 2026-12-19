// Composition checks for the two additive target tools.
//
// `animator_select` and `animator_patch` are not transport features: `server.mjs`
// composes them from the legacy document tools (one `animator_inspect`
// snapshot, then one `animator_apply` `replace_document`). These checks cover
// four levels, without Cargo, a browser or any live service:
//
//   1. the wrapper against a recording stub owner: exact call sequence, one
//      atomic replace at the caller's revision, refusals before any write;
//   2. `tools.json` and `protocol.mjs` agreement, so the advertised surface
//      carries the two additive names next to the nine legacy ones;
//   3. the real `node server.mjs` process over stdin/stdout: `tools/list`,
//      open, select, a valid patch, a refused patch, a stale patch and undo;
//   4. the real loopback bridge with a simulated browser peer forwarding every
//      generic tool call to a real standalone store, so the composed pair works
//      through the bridge transport as two sequential legacy calls.
//
// Run with: node --test animator/mcp/tests/targets-tools.test.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { Peer, TEST_ORIGIN, TEST_SECRET } from './bridge-peer.mjs';
import { createBridge } from '../bridge.mjs';
import {
  ADDITIVE_BRIDGE_TOOL_NAMES,
  BRIDGE_ONLY_TOOL_NAMES,
  LEGACY_TOOL_NAMES,
  SERVER_NAME,
  CHECKPOINT_TOOL_NAMES,
  COMPARISON_TOOL_NAMES,
  PROJECT_TOOL_NAMES,
  REACH_TOOL_NAMES,
  STORYBOARD_TOOL_NAMES,
  VARIANT_TOOL_NAMES,
  MOTION_TOOL_NAMES,
  STANDALONE_ONLY_TOOL_NAMES,
  STANDALONE_TOOL_NAMES,
  TARGET_TOOL_NAMES,
} from '../protocol.mjs';
import { composeTargets, tools as advertisedTools } from '../server.mjs';
import { TARGET_TOOL_DEFINITIONS } from '../targets.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const serverPath = join(repoRoot, 'animator/mcp/server.mjs');
const orbitRon = await readFile(join(repoRoot, 'examples/orbit/animator.ron'), 'utf8');
const orbit = JSON.parse(readFileSync(join(repoRoot, 'animator/editor/demo/orbit.json'), 'utf8'));

const clone = (value) => JSON.parse(JSON.stringify(value));
const bodyOf = (result) => JSON.parse(result.content[0].text);

// ---------------------------------------------------------------------------
// 1. wrapper over a recording stub owner
// ---------------------------------------------------------------------------

/**
 * A standalone-shaped stub: the same `{ call, close }` contract, a real
 * document, and a call log so the composition sequence is visible.
 */
function stubOwner({ document = clone(orbit), revision = 0 } = {}) {
  const calls = [];
  const state = { document, revision };
  return {
    calls,
    state,
    async call(name, args) {
      calls.push({ name, args });
      if (name === 'animator_inspect') {
        assert.equal(args.mode, 'snapshot');
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ok: true, revision: state.revision, document: state.document }),
            },
          ],
          isError: false,
        };
      }
      if (name === 'animator_apply') {
        if (args.base_revision !== state.revision) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  revision: state.revision,
                  error: {
                    code: 'revision_conflict',
                    message: `expected revision ${state.revision}, got ${args.base_revision}`,
                    expected: state.revision,
                    actual: args.base_revision,
                  },
                }),
              },
            ],
            isError: true,
          };
        }
        assert.equal(args.command.type, 'replace_document');
        state.document = args.command.document;
        state.revision += 1;
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ok: true, revision: state.revision, commands: 1 }),
            },
          ],
          isError: false,
        };
      }
      throw new Error(`stub owner received unexpected tool ${name}`);
    },
    async close() {},
  };
}

test('legacy tools pass through the wrapper unchanged', async () => {
  const owner = stubOwner();
  let calls = 0;
  const selected = composeTargets({
    async call(name, args) {
      calls += 1;
      assert.equal(name, 'animator_sample');
      assert.deepEqual(args, { clip: 'wave', skin: 'default', time_s: 0 });
      return { content: [{ type: 'text', text: '{"ok":true}' }], isError: false };
    },
    async close() {},
  });
  const result = await selected.call('animator_sample', { clip: 'wave', skin: 'default', time_s: 0 });
  assert.equal(calls, 1);
  assert.deepEqual(result, { content: [{ type: 'text', text: '{"ok":true}' }], isError: false });
  assert.equal(typeof selected.close, 'function');
  assert.equal(owner.calls.length, 0);
});

test('animator_select reads one snapshot and never writes', async () => {
  const owner = stubOwner({ revision: 7 });
  const composed = composeTargets(owner);
  const body = bodyOf(await composed.call('animator_select', { kinds: ['node'], limit: 2 }));
  assert.equal(body.ok, true);
  assert.equal(body.revision, 7);
  assert.equal(body.targets.length, 2);
  assert.deepEqual(body.kinds, ['node']);
  assert.deepEqual(
    owner.calls.map((entry) => entry.name),
    ['animator_inspect'],
  );
});

test('animator_select reports a stale base_revision without reading targets', async () => {
  const owner = stubOwner({ revision: 4 });
  const composed = composeTargets(owner);
  const result = await composed.call('animator_select', { base_revision: 3 });
  assert.equal(result.isError, true);
  const body = bodyOf(result);
  assert.equal(body.ok, false);
  assert.equal(body.revision, 4);
  assert.equal(body.error.code, 'revision_conflict');
  assert.deepEqual(
    owner.calls.map((entry) => entry.name),
    ['animator_inspect'],
  );
});

test('animator_patch writes exactly one replace_document at the caller revision', async () => {
  const owner = stubOwner({ revision: 2 });
  const composed = composeTargets(owner);
  const result = await composed.call('animator_patch', {
    base_revision: 2,
    operations: [
      { op: 'update', kind: 'clip', id: 'wave', fields: { looping: false } },
      { op: 'create', kind: 'layer', value: { id: 'overlay', name: 'Overlay' } },
    ],
  });
  assert.equal(result.isError, false);
  const body = bodyOf(result);
  assert.equal(body.ok, true);
  assert.equal(body.revision, 3);
  assert.equal(body.base_revision, 2);
  assert.deepEqual(
    body.applied.map((entry) => `${entry.op} ${entry.kind} ${entry.id}`),
    ['update clip wave', 'create layer overlay'],
  );
  assert.deepEqual(
    owner.calls.map((entry) => entry.name),
    ['animator_inspect', 'animator_apply'],
  );
  assert.equal(owner.calls[1].args.base_revision, 2);
  assert.equal(owner.calls[1].args.command.type, 'replace_document');
  const layers = owner.state.document.layers.map((layer) => layer.id);
  assert.ok(layers.includes('overlay'));
});

test('a helper refusal and a stale revision never reach the store', async () => {
  const owner = stubOwner({ revision: 5 });
  const composed = composeTargets(owner);

  const refused = await composed.call('animator_patch', {
    base_revision: 5,
    operations: [{ op: 'delete', kind: 'node', id: 'pelvis' }],
  });
  assert.equal(refused.isError, true);
  const body = bodyOf(refused);
  assert.equal(body.ok, false);
  assert.equal(body.revision, 5);
  assert.equal(body.error.code, 'node_in_use');
  assert.equal(body.error.details.path, 'operations[0]');

  const stale = await composed.call('animator_patch', {
    base_revision: 4,
    operations: [{ op: 'update', kind: 'clip', id: 'wave', fields: { looping: false } }],
  });
  const staleBody = bodyOf(stale);
  assert.equal(staleBody.error.code, 'revision_conflict');
  assert.deepEqual(
    owner.calls.map((entry) => entry.name),
    ['animator_inspect', 'animator_inspect'],
  );
  assert.equal(owner.state.revision, 5);
});

test('a store refusal is forwarded with its own code and revision', async () => {
  const owner = stubOwner({ revision: 1 });
  const composed = composeTargets({
    async call(name, args) {
      if (name === 'animator_inspect' && args.mode === 'snapshot') {
        return {
          content: [
            { type: 'text', text: JSON.stringify({ ok: true, revision: 1, document: owner.state.document }) },
          ],
          isError: false,
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: false,
              revision: 1,
              error: {
                code: 'revision_conflict',
                message: 'expected revision 1, got 0',
                expected: 0,
                actual: 1,
              },
            }),
          },
        ],
        isError: true,
      };
    },
    async close() {},
  });
  const result = await composed.call('animator_patch', {
    base_revision: 1,
    operations: [{ op: 'update', kind: 'clip', id: 'wave', fields: { looping: false } }],
  });
  assert.equal(result.isError, true);
  const body = bodyOf(result);
  assert.equal(body.ok, false);
  assert.equal(body.revision, 1);
  assert.equal(body.error.code, 'revision_conflict');
  assert.equal(body.error.expected, 0);
  assert.equal(body.error.actual, 1);
});

test('unexpected arguments and an unloaded store are refused compactly', async () => {
  const composed = composeTargets(stubOwner());

  for (const [name, args, code] of [
    ['animator_select', { bogus: 1 }, 'invalid_argument'],
    ['animator_select', { limit: 0 }, 'invalid_value'],
    ['animator_select', { ids: ['missing'] }, 'not_found'],
    ['animator_patch', { operations: [] }, 'invalid_argument'],
    ['animator_patch', { base_revision: -1, operations: [] }, 'invalid_argument'],
    ['animator_patch', { base_revision: 0, operations: 'no' }, 'invalid_argument'],
  ]) {
    const body = bodyOf(await composed.call(name, args));
    assert.equal(body.ok, false, `${name} ${JSON.stringify(args)}`);
    assert.equal(body.error.code, code, `${name} ${JSON.stringify(args)}`);
  }

  const unloaded = composeTargets({
    async call() {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ ok: false, revision: 0, error: { code: 'not_loaded', message: 'no document is loaded' } }),
          },
        ],
        isError: true,
      };
    },
    async close() {},
  });
  const result = await unloaded.call('animator_select', {});
  assert.equal(result.isError, true);
  assert.deepEqual(bodyOf(result), {
    ok: false,
    revision: 0,
    error: { code: 'not_loaded', message: 'no document is loaded' },
  });
});

test('composed sequences are serialized against every other call', async () => {
  const order = [];
  let document = clone(orbit);
  let revision = 0;
  const owner = {
    async call(name, args) {
      order.push(`${name}:start`);
      // Yield so an overlapping call would interleave if the queue were absent.
      await new Promise((resolveYield) => setTimeout(resolveYield, 5));
      order.push(`${name}:end`);
      if (name === 'animator_inspect') {
        return {
          content: [
            { type: 'text', text: JSON.stringify({ ok: true, revision, document }) },
          ],
          isError: false,
        };
      }
      if (name === 'animator_apply') {
        document = args.command.document;
        revision += 1;
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, revision }) }],
          isError: false,
        };
      }
      return { content: [{ type: 'text', text: '{"ok":true}' }], isError: false };
    },
    async close() {},
  };
  const composed = composeTargets(owner);
  const select = composed.call('animator_select', { kinds: ['clip'] });
  const legacy = composed.call('animator_ping_like', {});
  const patch = composed.call('animator_patch', {
    base_revision: 0,
    operations: [{ op: 'update', kind: 'clip', id: 'wave', fields: { looping: false } }],
  });
  const [selected, , patched] = await Promise.all([select, legacy, patch]);
  assert.equal(bodyOf(selected).ok, true);
  assert.equal(bodyOf(patched).ok, true);
  assert.deepEqual(order, [
    'animator_inspect:start',
    'animator_inspect:end',
    'animator_ping_like:start',
    'animator_ping_like:end',
    'animator_inspect:start',
    'animator_inspect:end',
    'animator_apply:start',
    'animator_apply:end',
  ]);
});

// ---------------------------------------------------------------------------
// 2. advertised surface
// ---------------------------------------------------------------------------

test('tools.json carries the additive definitions after the legacy nine', () => {
  const names = advertisedTools.map((tool) => tool.name);
  assert.deepEqual(names, [
    ...STANDALONE_TOOL_NAMES,
    ...TARGET_TOOL_NAMES,
    ...CHECKPOINT_TOOL_NAMES,
    ...REACH_TOOL_NAMES,
    ...VARIANT_TOOL_NAMES,
    ...STANDALONE_ONLY_TOOL_NAMES,
    ...MOTION_TOOL_NAMES,
    ...STORYBOARD_TOOL_NAMES,
    ...COMPARISON_TOOL_NAMES,
    ...PROJECT_TOOL_NAMES,
    ...BRIDGE_ONLY_TOOL_NAMES.slice(0, 3),
    'animator_assets',
    ...BRIDGE_ONLY_TOOL_NAMES.slice(3),
  ]);
  assert.deepEqual(
    [...LEGACY_TOOL_NAMES],
    [
      ...STANDALONE_TOOL_NAMES,
      ...BRIDGE_ONLY_TOOL_NAMES.filter((name) => !ADDITIVE_BRIDGE_TOOL_NAMES.includes(name)),
    ],
  );
  // The checkpoint tool sits between the additive targets and the bridge-only
  // tail. Both modes serve it and its schema is shared, so it must stay out of
  // the legacy projection and out of the bridge-only name list.
  for (const name of CHECKPOINT_TOOL_NAMES) {
    assert.equal(LEGACY_TOOL_NAMES.includes(name), false, `${name} must stay out of the legacy projection`);
    assert.equal(BRIDGE_ONLY_TOOL_NAMES.includes(name), false, `${name} must not be bridge-only`);
  }
  for (const name of ADDITIVE_BRIDGE_TOOL_NAMES) {
    assert.equal(LEGACY_TOOL_NAMES.includes(name), false, `${name} must stay additive`);
  }
  for (const definition of TARGET_TOOL_DEFINITIONS) {
    const shipped = advertisedTools.find((tool) => tool.name === definition.name);
    assert.ok(shipped !== undefined, `tools.json is missing ${definition.name}`);
    assert.equal(shipped.description, definition.description);
    assert.deepEqual(shipped.inputSchema, definition.inputSchema);
  }
  const patch = advertisedTools.find((tool) => tool.name === 'animator_patch');
  assert.deepEqual(patch.inputSchema.required, ['base_revision', 'operations']);
  // The nullable animator ID reference is declared once and reused by the
  // parent, mask and default-attachment fields, and only the tool that
  // references it ships it.
  assert.deepEqual(patch.inputSchema.$defs.idOrNull, {
    anyOf: [{ $ref: '#/$defs/id' }, { type: 'null' }],
  });
  assert.equal(
    JSON.stringify(patch.inputSchema).split('"$ref":"#/$defs/idOrNull"').length - 1,
    8,
  );
  const select = advertisedTools.find((tool) => tool.name === 'animator_select');
  assert.equal(Object.hasOwn(select.inputSchema.$defs, 'idOrNull'), false);
  assert.equal(Object.hasOwn(select.inputSchema, 'required'), false);
  for (const name of TARGET_TOOL_NAMES) {
    const tool = advertisedTools.find((entry) => entry.name === name);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.ok(Object.hasOwn(tool.inputSchema.properties, 'base_revision'));
  }
});

// ---------------------------------------------------------------------------
// 3. the real stdio process
// ---------------------------------------------------------------------------

/** Drive one real `node server.mjs` process with newline-delimited JSON-RPC. */
function runProcess(requests) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [serverPath], {
      cwd: repoRoot,
      env: { ...process.env, AVENGINE_ANIMATOR_MCP_BRIDGE: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', rejectRun);
    child.on('close', (code) => {
      resolveRun({
        code,
        stderr,
        lines: stdout
          .split('\n')
          .filter((line) => line.length > 0)
          .map((line) => JSON.parse(line)),
      });
    });
    child.stdin.end(requests.map((line) => JSON.stringify(line)).join('\n') + '\n');
  });
}

test('the real stdio process advertises and runs the additive tools', async () => {
  const request = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
  const opened = await runProcess([
    request(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'targets-tools', version: '1' },
    }),
    request(2, 'tools/list', {}),
    request(3, 'tools/call', { name: 'animator_open', arguments: { content: orbitRon } }),
    request(4, 'tools/call', {
      name: 'animator_select',
      arguments: { kinds: ['node', 'clip'], limit: 3 },
    }),
  ]);
  assert.equal(opened.code, 0, opened.stderr);
  assert.equal(opened.stderr, '');
  assert.deepEqual(
    opened.lines.map((line) => line.id),
    [1, 2, 3, 4],
  );
  assert.equal(opened.lines[0].result.serverInfo.name, SERVER_NAME);
  assert.deepEqual(
    opened.lines[1].result.tools.map((tool) => tool.name),
    [
      ...STANDALONE_TOOL_NAMES,
      ...TARGET_TOOL_NAMES,
      ...CHECKPOINT_TOOL_NAMES,
      ...REACH_TOOL_NAMES,
      ...VARIANT_TOOL_NAMES,
      ...STANDALONE_ONLY_TOOL_NAMES,
      ...MOTION_TOOL_NAMES,
      ...STORYBOARD_TOOL_NAMES,
      ...COMPARISON_TOOL_NAMES,
      ...PROJECT_TOOL_NAMES,
      'animator_assets',
    ],
  );

  const openBody = JSON.parse(opened.lines[2].result.content[0].text);
  assert.equal(openBody.ok, true);
  assert.equal(opened.lines[2].result.isError, false);

  const selected = opened.lines[3].result;
  assert.equal(selected.isError, false);
  const selectBody = JSON.parse(selected.content[0].text);
  assert.equal(selectBody.ok, true);
  assert.equal(selectBody.revision, openBody.revision);
  assert.equal(selectBody.returned, 3);
  assert.deepEqual(selectBody.kinds, ['node', 'clip']);
  assert.ok(selectBody.targets.length > 0);
});

test('valid, refused, stale and undone patches through the real process', async () => {
  const request = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
  const outcome = await runProcess([
    request(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'targets-tools', version: '1' },
    }),
    request(2, 'tools/call', { name: 'animator_open', arguments: { content: orbitRon } }),
    request(3, 'tools/call', {
      name: 'animator_patch',
      arguments: {
        base_revision: 0,
        operations: [
          { op: 'update', kind: 'clip', id: 'wave', fields: { looping: false } },
          { op: 'create', kind: 'layer', value: { id: 'overlay', name: 'Overlay' } },
          {
            op: 'build_skeleton',
            anchors: [
              { id: 'probe_a', x: 10, y: 10 },
              { id: 'probe_b', x: 20, y: 10 },
            ],
            links: [
              { parent: 'root', child: 'probe_a' },
              { parent: 'probe_a', child: 'probe_b' },
            ],
          },
        ],
      },
    }),
    // A patch the helper refuses: the store must keep the document it has.
    request(4, 'tools/call', {
      name: 'animator_patch',
      arguments: { base_revision: 1, operations: [{ op: 'delete', kind: 'node', id: 'pelvis' }] },
    }),
    // A patch at a stale revision: refused before the store is written.
    request(5, 'tools/call', {
      name: 'animator_patch',
      arguments: {
        base_revision: 0,
        operations: [{ op: 'update', kind: 'clip', id: 'wave', fields: { looping: true } }],
      },
    }),
    request(6, 'tools/call', {
      name: 'animator_select',
      arguments: { kinds: ['layer'], ids: ['overlay'] },
    }),
    request(7, 'tools/call', { name: 'animator_undo', arguments: { base_revision: 1 } }),
    request(8, 'tools/call', {
      name: 'animator_select',
      arguments: { kinds: ['layer'], ids: ['overlay'] },
    }),
    request(9, 'tools/call', { name: 'animator_select', arguments: { ids: ['overlay'] } }),
  ]);
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.equal(outcome.stderr, '');
  const replies = new Map(outcome.lines.map((line) => [line.id, line]));

  const applied = replies.get(3).result;
  assert.equal(applied.isError, false);
  const appliedBody = JSON.parse(applied.content[0].text);
  assert.equal(appliedBody.ok, true);
  assert.equal(appliedBody.base_revision, 0);
  assert.equal(appliedBody.revision, 1);
  assert.equal(appliedBody.applied.length, 3);
  assert.equal(appliedBody.applied[2].op, 'build_skeleton');
  assert.deepEqual(appliedBody.applied[2].created, ['probe_a', 'probe_b']);

  const refused = replies.get(4).result;
  assert.equal(refused.isError, true);
  const refusedBody = JSON.parse(refused.content[0].text);
  assert.equal(refusedBody.error.code, 'node_in_use');
  assert.equal(refusedBody.revision, 1);

  const stale = replies.get(5).result;
  assert.equal(stale.isError, true);
  assert.equal(JSON.parse(stale.content[0].text).error.code, 'revision_conflict');

  const present = JSON.parse(replies.get(6).result.content[0].text);
  assert.equal(present.ok, true);
  assert.deepEqual(
    present.targets.map((target) => target.id),
    ['overlay'],
  );

  const undone = replies.get(7).result;
  assert.equal(undone.isError, false);
  const undoneBody = JSON.parse(undone.content[0].text);
  assert.equal(undoneBody.ok, true);
  assert.equal(undoneBody.revision, 2);

  const gone = JSON.parse(replies.get(8).result.content[0].text);
  assert.equal(gone.ok, false);
  assert.equal(gone.error.code, 'not_found');
  assert.equal(replies.get(8).result.isError, true);

  const ambiguous = JSON.parse(replies.get(9).result.content[0].text);
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.error.code, 'not_found');
});

// ---------------------------------------------------------------------------
// 4. simulated bridge forwarding
// ---------------------------------------------------------------------------

test('the composed pair runs through the loopback bridge as legacy calls', async (t) => {
  const { createStandalone } = await import('../standalone.mjs');
  const store = await createStandalone();
  t.after(async () => {
    await store.close();
  });
  const opened = await store.call('animator_open', { content: orbitRon });
  assert.equal(JSON.parse(opened.content[0].text).ok, true);

  const bridge = await createBridge({
    config: { origin: TEST_ORIGIN, secret: TEST_SECRET, port: 0 },
    timeouts: { handshakeMs: 2_000, authMs: 2_000, toolMs: 5_000, writeMs: 2_000 },
    stderr: () => {},
  });
  t.after(async () => {
    await bridge.close();
  });

  const peer = await Peer.connect(bridge.port);
  peer.upgrade();
  assert.equal(await peer.readHttpStatus(), 101);
  peer.authenticate();
  assert.deepEqual(await peer.nextJson(), {
    type: 'bridge_auth_ok',
    protocol: 'avengine-animator-mcp-bridge-v1',
  });

  // The simulated browser answers every generic tool call from the real store,
  // exactly as the editor does, and records what reached the wire.
  const forwarded = [];
  let pumping = true;
  const pump = (async () => {
    while (pumping) {
      let message;
      try {
        message = await peer.nextJson();
      } catch {
        return;
      }
      assert.equal(message.type, 'tool_request');
      forwarded.push({ id: message.id, name: message.name, arguments: message.arguments });
      const result = await store.call(message.name, message.arguments);
      peer.sendText({ type: 'tool_result', id: message.id, result });
    }
  })();
  t.after(async () => {
    pumping = false;
    peer.destroy();
    await pump;
  });

  const composed = composeTargets(bridge);
  const selected = JSON.parse(
    (await composed.call('animator_select', { kinds: ['clip'], limit: 1 })).content[0].text,
  );
  assert.equal(selected.ok, true);
  const patched = await composed.call('animator_patch', {
    base_revision: selected.revision,
    operations: [
      { op: 'update', kind: 'clip', id: 'wave', fields: { looping: false } },
      {
        op: 'build_skeleton',
        anchors: [
          { id: 'probe_a', x: 10, y: 10 },
          { id: 'probe_b', x: 20, y: 10 },
        ],
        links: [
          { parent: 'root', child: 'probe_a' },
          { parent: 'probe_a', child: 'probe_b' },
        ],
      },
    ],
  });
  assert.equal(patched.isError, false);
  const patchedBody = JSON.parse(patched.content[0].text);
  assert.equal(patchedBody.ok, true);
  assert.equal(patchedBody.revision, selected.revision + 1);

  // Only legacy names crossed the bridge, one request at a time, and the write
  // used the revision the read reported — no tab or peer change in between.
  assert.deepEqual(
    forwarded.map((entry) => entry.name),
    ['animator_inspect', 'animator_inspect', 'animator_apply'],
  );
  assert.deepEqual(
    forwarded.map((entry) => entry.id),
    ['1', '2', '3'],
  );
  assert.equal(forwarded[2].arguments.base_revision, selected.revision);
  assert.equal(forwarded[2].arguments.command.type, 'replace_document');

  const snapshot = JSON.parse(
    (await store.call('animator_inspect', { mode: 'summary' })).content[0].text,
  );
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.revision, patchedBody.revision);
  const built = JSON.parse(
    (await composed.call('animator_select', {
      kinds: ['node'],
      ids: ['probe_a', 'probe_b'],
    })).content[0].text,
  );
  assert.deepEqual(built.targets.map((target) => target.parent), ['root', 'probe_a']);
});

// ---------------------------------------------------------------------------
// Multiple node pose targets over standalone and bridge
// ---------------------------------------------------------------------------

const poseTransform = (x, y, rotation, sx = 1, sy = 1) => ({
  translation: { x, y },
  rotation_rad: rotation,
  scale: { x: sx, y: sy },
});

/**
 * Exercise multi-node local pose edits through one composed tool surface.
 *
 * `composed` may own a standalone store or be composed over the loopback
 * bridge, so the same assertions cover both transports.
 */
async function checkMultipleNodePoseTargets(composed) {
  const before = bodyOf(
    await composed.call('animator_select', { kinds: ['node'], ids: ['chest', 'head'] }),
  );
  assert.equal(before.ok, true);
  const baseRevision = before.revision;
  const original = new Map(before.targets.map((target) => [target.id, target.local]));
  const chestPose = poseTransform(4, 3, 0.25);
  const headPose = poseTransform(12, 0, -0.5, 1.5, 0.75);

  const patched = bodyOf(
    await composed.call('animator_patch', {
      base_revision: baseRevision,
      operations: [
        { op: 'update', kind: 'node', id: 'chest', fields: { local: chestPose } },
        { op: 'update', kind: 'node', id: 'head', fields: { local: headPose } },
      ],
    }),
  );
  assert.equal(patched.ok, true, JSON.stringify(patched));
  assert.equal(patched.revision, baseRevision + 1);
  assert.deepEqual(patched.applied, [
    { index: 0, op: 'update', kind: 'node', id: 'chest' },
    { index: 1, op: 'update', kind: 'node', id: 'head' },
  ]);
  const samples = bodyOf(
    await composed.call('animator_sample', { skin: 'orbit', time_s: 0 }),
  );
  assert.equal(samples.ok, true);
  assert.deepEqual(samples.sample.nodes.find((node) => node.id === 'chest').local, chestPose);
  assert.deepEqual(samples.sample.nodes.find((node) => node.id === 'head').local, headPose);

  // A stale revision writes nothing even with a valid repaint target.
  const stale = await composed.call('animator_patch', {
    base_revision: baseRevision,
    operations: [
      { op: 'update', kind: 'node', id: 'chest', fields: { local: poseTransform(9, 9, 0.5) } },
    ],
  });
  assert.equal(stale.isError, true);
  assert.equal(bodyOf(stale).error.code, 'revision_conflict');

  // A late invalid target discards the earlier valid pose update.
  const late = await composed.call('animator_patch', {
    base_revision: patched.revision,
    operations: [
      { op: 'update', kind: 'node', id: 'chest', fields: { local: poseTransform(7, 7, 0.75) } },
      {
        op: 'update',
        kind: 'node',
        id: 'missing_pose_node',
        fields: { local: poseTransform(1, 1, 0) },
      },
    ],
  });
  assert.equal(late.isError, true);
  assert.equal(bodyOf(late).error.code, 'not_found');

  const unchanged = bodyOf(
    await composed.call('animator_select', { kinds: ['node'], ids: ['chest', 'head'] }),
  );
  assert.equal(unchanged.revision, patched.revision);
  assert.deepEqual(
    unchanged.targets.find((target) => target.id === 'chest').local,
    chestPose,
  );
  assert.deepEqual(unchanged.targets.find((target) => target.id === 'head').local, headPose);

  // One undo restores both node poses as one history step.
  const undone = bodyOf(
    await composed.call('animator_undo', { base_revision: patched.revision }),
  );
  assert.equal(undone.ok, true, JSON.stringify(undone));
  assert.equal(undone.revision, patched.revision + 1);
  const restored = bodyOf(
    await composed.call('animator_select', { kinds: ['node'], ids: ['chest', 'head'] }),
  );
  for (const target of restored.targets) {
    assert.deepEqual(target.local, original.get(target.id));
  }
}

test('multiple node pose targets use one revision and undo in standalone', async (t) => {
  const { createStandalone } = await import('../standalone.mjs');
  const store = await createStandalone();
  t.after(async () => {
    await store.close();
  });
  assert.equal(bodyOf(await store.call('animator_open', { content: orbitRon })).ok, true);
  await checkMultipleNodePoseTargets(composeTargets(store));
});

test('multiple node pose targets use one revision and undo through the bridge', async (t) => {
  const { createStandalone } = await import('../standalone.mjs');
  const store = await createStandalone();
  t.after(async () => {
    await store.close();
  });
  assert.equal(bodyOf(await store.call('animator_open', { content: orbitRon })).ok, true);
  const bridge = await createBridge({
    config: { origin: TEST_ORIGIN, secret: TEST_SECRET, port: 0 },
    timeouts: { handshakeMs: 2_000, authMs: 2_000, toolMs: 5_000, writeMs: 2_000 },
    stderr: () => {},
  });
  t.after(async () => {
    await bridge.close();
  });
  const peer = await Peer.connect(bridge.port);
  peer.upgrade();
  assert.equal(await peer.readHttpStatus(), 101);
  peer.authenticate();
  assert.deepEqual(await peer.nextJson(), {
    type: 'bridge_auth_ok',
    protocol: 'avengine-animator-mcp-bridge-v1',
  });
  let pumping = true;
  const pump = (async () => {
    while (pumping) {
      let message;
      try {
        message = await peer.nextJson();
      } catch {
        return;
      }
      assert.equal(message.type, 'tool_request');
      const result = await store.call(message.name, message.arguments);
      peer.sendText({ type: 'tool_result', id: message.id, result });
    }
  })();
  t.after(async () => {
    pumping = false;
    peer.destroy();
    await pump;
  });
  await checkMultipleNodePoseTargets(composeTargets(bridge));
});

// ---------------------------------------------------------------------------
// Mirrored pose targets over standalone and bridge
// ---------------------------------------------------------------------------

const MIRRORED_NODE_PAIRS = [
  ['upper_arm.L', 'upper_arm.R'],
  ['thigh.L', 'thigh.R'],
];

/** The documented mirror read: explicit node pairs plus one node page. */
async function readMirrorPose(composed) {
  const symmetry = bodyOf(await composed.call('animator_inspect', { mode: 'symmetry' }));
  assert.equal(symmetry.ok, true);
  const pairs = symmetry.pairs
    .filter((pair) => pair.left.kind === 'node' && pair.right.kind === 'node')
    .map((pair) => [pair.left.node, pair.right.node]);
  const ids = [...new Set([...pairs.flat(), 'head'])];
  const read = bodyOf(await composed.call('animator_select', { kinds: ['node'], ids }));
  assert.equal(read.ok, true);
  return {
    pairs,
    read,
    locals: new Map(read.targets.map((target) => [target.id, target.local])),
  };
}

/** One atomic swap of every explicit node pair, as documented. */
async function mirrorPose(composed, extraOperations = []) {
  const { pairs, read, locals } = await readMirrorPose(composed);
  const operations = pairs.flatMap(([left, right]) => [
    { op: 'update', kind: 'node', id: left, fields: { local: locals.get(right) } },
    { op: 'update', kind: 'node', id: right, fields: { local: locals.get(left) } },
  ]);
  operations.push(...extraOperations);
  const result = await composed.call('animator_patch', {
    base_revision: read.revision,
    operations,
  });
  return { pairs, read, locals, result, body: bodyOf(result) };
}

async function nodeLocals(composed, ids) {
  const selected = bodyOf(await composed.call('animator_select', { kinds: ['node'], ids }));
  assert.equal(selected.ok, true);
  return {
    revision: selected.revision,
    locals: new Map(selected.targets.map((target) => [target.id, target.local])),
  };
}

/**
 * Mirror a pose with the documented symmetry read plus one atomic patch.
 *
 * `composed` may own a standalone store or be composed over the loopback
 * bridge, so the same assertions cover both transports.
 */
async function checkMirroredPoseTargets(composed) {
  const readIds = [...MIRRORED_NODE_PAIRS.flat(), 'head'];
  const declared = bodyOf(
    await composed.call('animator_apply', {
      base_revision: (await nodeLocals(composed, readIds)).revision,
      commands: MIRRORED_NODE_PAIRS.map(([left, right]) => ({
        type: 'set_symmetric_pair',
        left: { kind: 'node', node: left },
        right: { kind: 'node', node: right },
      })),
    }),
  );
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const original = await nodeLocals(composed, readIds);

  const first = await mirrorPose(composed);
  assert.equal(first.result.isError, false);
  assert.equal(first.body.ok, true, JSON.stringify(first.body));
  assert.equal(first.pairs.length, 2);
  assert.equal(first.body.revision, original.revision + 1);
  assert.deepEqual(
    first.body.applied.map((entry) => entry.id).sort(),
    [...MIRRORED_NODE_PAIRS.flat()].sort(),
  );
  const mirrored = await nodeLocals(composed, readIds);
  for (const [left, right] of first.pairs) {
    assert.deepEqual(mirrored.locals.get(left), original.locals.get(right));
    assert.deepEqual(mirrored.locals.get(right), original.locals.get(left));
  }
  assert.deepEqual(mirrored.locals.get('head'), original.locals.get('head'));

  // One undo restores both ends of both pairs as a single history step.
  const undone = bodyOf(
    await composed.call('animator_undo', { base_revision: mirrored.revision }),
  );
  assert.equal(undone.ok, true, JSON.stringify(undone));
  const restored = await nodeLocals(composed, readIds);
  for (const id of readIds) assert.deepEqual(restored.locals.get(id), original.locals.get(id));
  const redone = bodyOf(await composed.call('animator_redo', { base_revision: restored.revision }));
  assert.equal(redone.ok, true, JSON.stringify(redone));
  const remirrored = await nodeLocals(composed, readIds);
  for (const [left, right] of first.pairs) {
    assert.deepEqual(remirrored.locals.get(left), original.locals.get(right));
    assert.deepEqual(remirrored.locals.get(right), original.locals.get(left));
  }

  // The swap is its own inverse: a second mirror restores the original pose.
  const second = await mirrorPose(composed);
  assert.equal(second.body.ok, true, JSON.stringify(second.body));
  assert.equal(second.body.revision, remirrored.revision + 1);
  const twice = await nodeLocals(composed, readIds);
  for (const id of readIds) assert.deepEqual(twice.locals.get(id), original.locals.get(id));

  // A late invalid target discards every swap in the same request.
  const refused = await mirrorPose(composed, [
    {
      op: 'update',
      kind: 'node',
      id: 'missing_mirror_node',
      fields: { local: poseTransform(1, 1, 0) },
    },
  ]);
  assert.equal(refused.result.isError, true);
  assert.equal(refused.body.error.code, 'not_found');
  const afterRefusal = await nodeLocals(composed, readIds);
  assert.equal(afterRefusal.revision, twice.revision);
  for (const id of readIds) {
    assert.deepEqual(afterRefusal.locals.get(id), original.locals.get(id));
  }
}

test('mirrored pose targets swap pairs and keep unpaired nodes in standalone', async (t) => {
  const { createStandalone } = await import('../standalone.mjs');
  const store = await createStandalone();
  t.after(async () => {
    await store.close();
  });
  assert.equal(bodyOf(await store.call('animator_open', { content: orbitRon })).ok, true);
  await checkMirroredPoseTargets(composeTargets(store));
});

test('mirrored pose targets swap pairs and keep unpaired nodes through the bridge', async (t) => {
  const { createStandalone } = await import('../standalone.mjs');
  const store = await createStandalone();
  t.after(async () => {
    await store.close();
  });
  assert.equal(bodyOf(await store.call('animator_open', { content: orbitRon })).ok, true);
  const bridge = await createBridge({
    config: { origin: TEST_ORIGIN, secret: TEST_SECRET, port: 0 },
    timeouts: { handshakeMs: 2_000, authMs: 2_000, toolMs: 5_000, writeMs: 2_000 },
    stderr: () => {},
  });
  t.after(async () => {
    await bridge.close();
  });
  const peer = await Peer.connect(bridge.port);
  peer.upgrade();
  assert.equal(await peer.readHttpStatus(), 101);
  peer.authenticate();
  assert.deepEqual(await peer.nextJson(), {
    type: 'bridge_auth_ok',
    protocol: 'avengine-animator-mcp-bridge-v1',
  });
  let pumping = true;
  const pump = (async () => {
    while (pumping) {
      let message;
      try {
        message = await peer.nextJson();
      } catch {
        return;
      }
      assert.equal(message.type, 'tool_request');
      const result = await store.call(message.name, message.arguments);
      peer.sendText({ type: 'tool_result', id: message.id, result });
    }
  })();
  t.after(async () => {
    pumping = false;
    peer.destroy();
    await pump;
  });
  await checkMirroredPoseTargets(composeTargets(bridge));
});

// ---------------------------------------------------------------------------
// 5. previews and pagination cursors share one revision
// ---------------------------------------------------------------------------

test('a preview keeps a target cursor valid and a commit invalidates it', async (t) => {
  const { createStandalone } = await import('../standalone.mjs');
  const store = await createStandalone();
  t.after(async () => {
    await store.close();
  });
  const composed = composeTargets(store);
  const opened = JSON.parse((await store.call('animator_open', { content: orbitRon })).content[0].text);
  assert.equal(opened.ok, true);

  const firstPage = JSON.parse(
    (await composed.call('animator_select', { kinds: ['node'], limit: 2 })).content[0].text,
  );
  assert.equal(firstPage.ok, true);
  assert.equal(firstPage.truncated, true);
  assert.equal(typeof firstPage.next_cursor, 'string');
  const cursor = firstPage.next_cursor;
  const revision = firstPage.revision;

  // A preview never moves the revision the cursor is bound to.
  const preview = JSON.parse(
    (
      await store.call('animator_apply', {
        base_revision: revision,
        command: {
          type: 'set_keyframe',
          clip: 'wave',
          node: 'chest',
          channel: 'rotation',
          time_s: 0.25,
          value: 0.1,
          interpolation: { mode: 'linear' },
        },
        preview: true,
      })
    ).content[0].text,
  );
  assert.equal(preview.ok, true);
  assert.equal(preview.preview, true);
  assert.equal(preview.revision, revision);
  assert.equal(preview.next_revision, revision + 1);

  const resumed = JSON.parse(
    (
      await composed.call('animator_select', {
        kinds: ['node'],
        limit: 2,
        cursor,
        base_revision: revision,
      })
    ).content[0].text,
  );
  assert.equal(resumed.ok, true);
  assert.equal(resumed.revision, revision);
  assert.ok(resumed.targets.length > 0);
  assert.ok(
    resumed.targets.every((target) => !firstPage.targets.some((seen) => seen.id === target.id)),
    'a preview must not disturb the page the cursor resumes',
  );

  // The commit the preview described does move it, so the old cursor is stale.
  const committed = JSON.parse(
    (
      await store.call('animator_apply', {
        base_revision: revision,
        command: {
          type: 'set_keyframe',
          clip: 'wave',
          node: 'chest',
          channel: 'rotation',
          time_s: 0.25,
          value: 0.1,
          interpolation: { mode: 'linear' },
        },
      })
    ).content[0].text,
  );
  assert.equal(committed.ok, true);
  assert.equal(committed.revision, revision + 1);

  // Without a base_revision the read takes the current revision, so the stale
  // cursor itself is what refuses: the edit the preview described happened.
  const stale = await composed.call('animator_select', {
    kinds: ['node'],
    limit: 2,
    cursor,
  });
  assert.equal(stale.isError, true);
  assert.equal(JSON.parse(stale.content[0].text).error.code, 'stale_cursor');
});

test('annotation pages keep a preview cursor and refuse it after commit', async (t) => {
  const { createStandalone } = await import('../standalone.mjs');
  const store = await createStandalone();
  t.after(async () => {
    await store.close();
  });
  const opened = bodyOf(await store.call('animator_open', { content: orbitRon }));
  assert.equal(opened.ok, true);
  const snapshot = bodyOf(await store.call('animator_inspect', { mode: 'snapshot' }));
  const document = clone(snapshot.document);
  // Alternate one role and one tag so each filter narrows the list on its own
  // and the pair narrows it further; the annotation kind is the only read that
  // offers those filters.
  document.annotations = document.skeleton.nodes.map((node, index) => ({
    target: { kind: 'node', node: node.id },
    roles: [index % 2 === 0 ? 'socket' : 'prop'],
    tags: [index % 3 === 0 ? 'reach' : 'pose'],
  }));
  const applied = bodyOf(
    await store.call('animator_apply', {
      base_revision: snapshot.revision,
      command: { type: 'replace_document', document },
    }),
  );
  assert.equal(applied.ok, true, JSON.stringify(applied));
  const revision = applied.revision;
  const composed = composeTargets(store);

  const sockets = document.skeleton.nodes.filter((_node, index) => index % 2 === 0);
  const expected = document.skeleton.nodes
    .filter((_node, index) => index % 6 === 0)
    .map((node) => node.id)
    .sort();
  assert.ok(expected.length > 1, 'the paired filters must leave more than one page');

  const firstPage = bodyOf(
    await composed.call('animator_select', {
      kinds: ['annotation'],
      role: 'socket',
      tag: 'reach',
      limit: 1,
    }),
  );
  assert.equal(firstPage.ok, true);
  assert.equal(firstPage.revision, revision);
  assert.equal(firstPage.counts.annotation, expected.length);
  assert.equal(firstPage.truncated, true);
  assert.equal(typeof firstPage.next_cursor, 'string');
  assert.deepEqual(firstPage.targets.map((target) => target.id), expected.slice(0, 1));
  const cursor = firstPage.next_cursor;

  // Each filter is meaningful on its own, and both still page.
  const roleOnly = bodyOf(
    await composed.call('animator_select', { kinds: ['annotation'], role: 'socket', limit: 100 }),
  );
  assert.equal(roleOnly.counts.annotation, sockets.length);
  const tagOnly = bodyOf(
    await composed.call('animator_select', { kinds: ['annotation'], tag: 'reach', limit: 100 }),
  );
  assert.equal(
    tagOnly.counts.annotation,
    document.skeleton.nodes.filter((_node, index) => index % 3 === 0).length,
  );

  // A preview never moves the revision the annotation cursor is bound to.
  const command = {
    type: 'set_keyframe',
    clip: 'wave',
    node: 'chest',
    channel: 'rotation',
    time_s: 0.25,
    value: 0.1,
    interpolation: { mode: 'linear' },
  };
  const preview = bodyOf(
    await store.call('animator_apply', { base_revision: revision, command, preview: true }),
  );
  assert.equal(preview.ok, true);
  assert.equal(preview.preview, true);
  assert.equal(preview.revision, revision);
  assert.equal(preview.next_revision, revision + 1);

  const resumed = bodyOf(
    await composed.call('animator_select', {
      kinds: ['annotation'],
      role: 'socket',
      tag: 'reach',
      limit: expected.length,
      cursor,
      base_revision: revision,
    }),
  );
  assert.equal(resumed.ok, true);
  assert.equal(resumed.revision, revision);
  assert.deepEqual(resumed.targets.map((target) => target.id), expected.slice(1));
  assert.equal(resumed.next_cursor, null);

  // The commit the preview described moves the revision, so the old annotation
  // cursor itself is what refuses.
  const committed = bodyOf(
    await store.call('animator_apply', { base_revision: revision, command }),
  );
  assert.equal(committed.ok, true);
  assert.equal(committed.revision, revision + 1);
  const stale = await composed.call('animator_select', {
    kinds: ['annotation'],
    role: 'socket',
    tag: 'reach',
    limit: 1,
    cursor,
  });
  assert.equal(stale.isError, true);
  assert.equal(JSON.parse(stale.content[0].text).error.code, 'stale_cursor');
});
