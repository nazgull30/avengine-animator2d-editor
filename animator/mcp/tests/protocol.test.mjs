//! Protocol, framing and lifecycle checks for the Node stdio server.
//!
//! Everything here runs against injected stub owners (`createSession` with a
//! stub `call`) or the real `server.mjs` entry with a `data:` factory module, so
//! the checks need no document store, no browser bridge and no Rust binary.
//! Covered: `initialize` negotiation, the full JSON-RPC error set, notification
//! and blank-line silence, request framing across chunk boundaries, the opt-in
//! request-size bound, and a clean EOF exit with stdout carrying JSON-RPC only.
//!
//! Process-level checks spawn `tests/protocol-fixture.mjs`, which imports the
//! real `main` and injects a stub owner; the product server has no environment
//! switch for the factory.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { isDirectInvocation } from '../server.mjs';

import {
  BRIDGE_ONLY_TOOL_NAMES,
  LATEST_PROTOCOL_VERSION,
  CHECKPOINT_TOOL_NAMES,
  MOTION_TOOL_NAMES,
  PROJECT_TOOL_NAMES,
  STANDALONE_ONLY_TOOL_NAMES,
  createSession,
  redactSecrets,
  SERVER_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '../protocol.mjs';
import { runStdio } from '../protocol-stdio.mjs';

const TOOLS = JSON.parse(readFileSync(new URL('../tools.json', import.meta.url), 'utf8'));
const DIRECTORY = fileURLToPath(new URL('.', import.meta.url));
const SERVER = join(DIRECTORY, '..', 'server.mjs');
const FIXTURE = join(DIRECTORY, 'protocol-fixture.mjs');

function stubOwner(overrides = {}) {
  return {
    calls: [],
    async call(name, args) {
      this.calls.push([name, args]);
      if (overrides.call) return overrides.call(name, args);
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, tool: name, args }) }] };
    },
    async close() {
      if (overrides.close) return overrides.close();
      return undefined;
    },
  };
}

function sink() {
  const lines = [];
  return {
    lines,
    write(text) {
      lines.push(text);
      return true;
    },
  };
}

async function* chunked(parts) {
  for (const part of parts) {
    yield typeof part === 'string' ? Buffer.from(part, 'utf8') : part;
  }
}

async function run({ parts, owner = stubOwner(), bridge = false, maxRequestBytes = 0, tools = TOOLS }) {
  const output = sink();
  const session = createSession({ tools, call: (name, args) => owner.call(name, args), bridge });
  await runStdio({ input: chunked(parts), output, session, maxRequestBytes });
  return {
    output: output.lines,
    messages: output.lines.map((line) => JSON.parse(line)),
    session,
    owner,
  };
}

function request(id, method, params) {
  return JSON.stringify(params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params });
}

function spawnFixture({ env = {}, requests, scenario = 'default' }) {
  return spawnSync(process.execPath, [FIXTURE, scenario], {
    input: requests,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      AVENGINE_ANIMATOR_MCP_BRIDGE: '',
      ...env,
    },
  });
}

const MODULE_FILES = ['server.mjs', 'protocol.mjs', 'protocol-stdio.mjs', 'native-preview.mjs', 'native-preview-discovery.mjs', 'storyboard.mjs', 'storyboard-detail.mjs', 'frame-selection.mjs', 'comparison.mjs', 'motion-library.mjs', 'project.mjs', 'assets.mjs', 'image-alpha.mjs', 'image-labels.mjs', 'reach.mjs', 'scope.mjs', 'targets.mjs', 'tools.json'];

/**
 * Copy the server modules into a scratch tree whose path contains spaces.
 *
 * `standalone.mjs` is deliberately not copied, so a plain `server.mjs` run from
 * there can only fail on the fixed module path — never on an injected one.
 */
function scratchServer() {
  const root = mkdtempSync(join(tmpdir(), 'mcp path with spaces-'));
  const nested = join(root, 'nested dir');
  const tests = join(nested, 'tests');
  mkdirSync(tests, { recursive: true });
  for (const file of MODULE_FILES) copyFileSync(join(DIRECTORY, '..', file), join(nested, file));
  copyFileSync(FIXTURE, join(tests, 'protocol-fixture.mjs'));
  return {
    root,
    nested,
    server: join(nested, 'server.mjs'),
    fixture: join(tests, 'protocol-fixture.mjs'),
  };
}

/**
 * Minimal standalone owner for a scratch tree.
 *
 * A scratch copy has no `standalone.mjs`, so a direct run there can only reach
 * a real session once the test supplies the factory itself.
 */
const STUB_STANDALONE = [
  'export async function createStandalone() {',
  '  return {',
  '    async call() {',
  '      return { content: [{ type: "text", text: "{\\"ok\\":true}" }] };',
  '    },',
  '    async close() {},',
  '  };',
  '}',
  '',
].join('\n');

test('initialize negotiates a supported revision and reports the server', async () => {
  const latest = await run({ parts: [request(1, 'initialize', { protocolVersion: '2025-06-18' })] });
  assert.equal(latest.messages.length, 1);
  assert.deepEqual(latest.messages[0], {
    jsonrpc: '2.0',
    id: 1,
    result: {
      protocolVersion: '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'avengine-animator-mcp', version: SERVER_VERSION },
    },
  });
  assert.equal(latest.session.isInitialized(), true);

  for (const version of SUPPORTED_PROTOCOL_VERSIONS) {
    const negotiated = await run({ parts: [request(1, 'initialize', { protocolVersion: version })] });
    assert.equal(negotiated.messages[0].result.protocolVersion, version);
  }

  const unknown = await run({ parts: [request(1, 'initialize', { protocolVersion: '1999-01-01' })] });
  assert.equal(unknown.messages[0].result.protocolVersion, LATEST_PROTOCOL_VERSION);

  const missing = await run({ parts: [request(1, 'initialize')] });
  assert.equal(missing.messages[0].result.protocolVersion, LATEST_PROTOCOL_VERSION);

  const badParams = await run({ parts: [request(1, 'initialize', [])] });
  assert.equal(badParams.messages[0].error.code, -32602);
  assert.equal(badParams.messages[0].error.message, 'Invalid params: initialize params must be an object');
});

test('notifications and blank lines produce no output', async () => {
  const result = await run({
    parts: [
      '\n',
      '   \n',
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n',
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }) + '\n',
    ],
  });
  assert.deepEqual(result.output, []);
  assert.equal(result.session.isInitialized(), true);
});

test('malformed requests answer the canonical JSON-RPC errors', async () => {
  const cases = [
    ['{not valid json\n', null, -32700, 'Parse error: '],
    ['[1,2]\n', null, -32600, 'Invalid Request: expected a JSON object'],
    ['null\n', null, -32600, 'Invalid Request: expected a JSON object'],
    ['"text"\n', null, -32600, 'Invalid Request: expected a JSON object'],
    ['{"jsonrpc":"2.0","id":{},"method":"ping"}\n', null, -32600, 'Invalid Request: id must be a string, number or null'],
    ['{"id":50,"method":"tools/list"}\n', 50, -32600, 'Invalid Request: jsonrpc must be "2.0"'],
    ['{"jsonrpc":"2.0","id":51}\n', 51, -32600, 'Invalid Request: method must be a string'],
    ['{"jsonrpc":"2.0","id":52,"method":"does/not/exist"}\n', 52, -32601, 'Method not found: does/not/exist'],
  ];
  for (const [line, id, code, message] of cases) {
    const result = await run({ parts: [line] });
    assert.equal(result.messages.length, 1, line.trim());
    assert.deepEqual(result.messages[0].jsonrpc, '2.0');
    assert.deepEqual(result.messages[0].id, id, line.trim());
    assert.equal(result.messages[0].error.code, code, line.trim());
    assert.ok(result.messages[0].error.message.startsWith(message), `${line.trim()} → ${result.messages[0].error.message}`);
    assert.equal(Object.hasOwn(result.messages[0], 'result'), false);
  }
});

test('a present null id still gets a response and ids are echoed verbatim', async () => {
  const nullId = await run({ parts: [JSON.stringify({ jsonrpc: '2.0', id: null, method: 'ping' })] });
  assert.equal(nullId.messages.length, 1);
  assert.equal(nullId.messages[0].id, null);
  assert.deepEqual(nullId.messages[0].result, {});

  const strings = await run({ parts: [`${request('abc', 'ping')}\n${request(0, 'ping')}\n${request(-1, 'ping')}\n`] });
  assert.deepEqual(
    strings.messages.map((message) => message.id),
    ['abc', 0, -1],
  );
});

test('tools/list advertises the mode list including the shared checkpoint tool and tools/call validates its params', async () => {
  const standalone = await run({ parts: [request(2, 'tools/list', {})] });
  assert.deepEqual(
    standalone.messages[0].result.tools.map((tool) => tool.name),
    TOOLS.filter((tool) => !BRIDGE_ONLY_TOOL_NAMES.includes(tool.name)).map((tool) => tool.name),
  );
  assert.ok(
    CHECKPOINT_TOOL_NAMES.every((name) =>
      standalone.messages[0].result.tools.some((tool) => tool.name === name),
    ),
    'the shared checkpoint tool must be advertised in standalone mode',
  );

  const bridge = await run({ parts: [request(2, 'tools/list')], bridge: true });
  assert.deepEqual(
    bridge.messages[0].result.tools.map((tool) => tool.name),
    TOOLS.filter(
      (tool) =>
        !STANDALONE_ONLY_TOOL_NAMES.includes(tool.name) &&
        !MOTION_TOOL_NAMES.includes(tool.name) &&
        !PROJECT_TOOL_NAMES.includes(tool.name),
    ).map((tool) => tool.name),
  );

  const select = standalone.messages[0].result.tools.find((tool) => tool.name === 'animator_select');
  assert.ok(select, 'animator_select must be advertised');
  assert.deepEqual(select.inputSchema.properties.cursor.oneOf, [
    { type: 'integer', minimum: 0 },
    { type: 'string', minLength: 1, maxLength: 512 },
  ]);

  const cases = [
    [JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: [] }), 'Invalid params: tools/call params must be an object'],
    [JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {} }), 'Invalid params: tool name is required'],
    [
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'animator_missing' } }),
      'Unknown tool: animator_missing',
    ],
    [
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'animator_open', arguments: [] } }),
      'Invalid params: arguments must be an object',
    ],
  ];
  for (const [line, message] of cases) {
    const result = await run({ parts: [line] });
    assert.equal(result.messages[0].error.code, -32602, message);
    assert.equal(result.messages[0].error.message, message);
  }

  for (const name of BRIDGE_ONLY_TOOL_NAMES) {
    const hidden = await run({
      parts: [JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name, arguments: {} } })],
    });
    assert.equal(hidden.messages[0].error.message, `Unknown tool: ${name}`);
  }
});

test('tools/call forwards a CallToolResult and defaults isError to false', async () => {
  const ok = await run({
    parts: [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'animator_inspect', arguments: { mode: 'summary' } },
      }),
    ],
  });
  assert.equal(ok.messages[0].result.content.length, 1);
  assert.equal(ok.messages[0].result.content[0].type, 'text');
  assert.equal(ok.messages[0].result.isError, false);
  assert.deepEqual(ok.owner.calls[0], ['animator_inspect', { mode: 'summary' }]);

  const noArguments = await run({
    parts: [JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'animator_inspect' } })],
  });
  assert.deepEqual(noArguments.owner.calls[0], ['animator_inspect', {}]);

  const failure = await run({
    parts: [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'animator_sample', arguments: {} },
      }),
    ],
    owner: stubOwner({ call: () => ({ content: [{ type: 'text', text: '{}' }], isError: true }) }),
  });
  assert.equal(failure.messages[0].result.isError, true);

  const broken = await run({
    parts: [JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'animator_undo' } })],
    owner: stubOwner({ call: () => ({}) }),
  });
  assert.equal(broken.messages[0].error.code, -32603);
  assert.equal(broken.messages[0].error.message, 'Internal error: animator_undo returned no content items');
});

test('a preview argument reaches the owner unchanged', async () => {
  const preview = {
    ok: true,
    revision: 3,
    next_revision: 4,
    preview: true,
    change_count: 1,
    truncated: false,
    changes: [{ path: '/clips/wave/name', change: 'changed', before: '"Wave"', after: '"Waving"' }],
  };
  const outcome = await run({
    parts: [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name: 'animator_apply', arguments: { base_revision: 3, commands: [], preview: true } },
      }),
    ],
    owner: stubOwner({
      call: () => ({ content: [{ type: 'text', text: JSON.stringify(preview) }], isError: false }),
    }),
  });
  // The transport neither strips the switch nor repairs the envelope: the
  // document owner sees the exact proposal and preview body.
  assert.deepEqual(outcome.owner.calls[0], [
    'animator_apply',
    { base_revision: 3, commands: [], preview: true },
  ]);
  assert.deepEqual(JSON.parse(outcome.messages[0].result.content[0].text), preview);
  assert.equal(outcome.messages[0].result.isError, false);
});

test('tools/call forwards an opaque target cursor unchanged', async () => {
  const cursor = 'WyIxIiw3LCJub2RlIiwicm9vdCJd';
  const result = await run({
    parts: [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'animator_select', arguments: { kinds: ['node'], cursor, limit: 4 } },
      }),
    ],
    owner: stubOwner({
      call: () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true }) }], isError: false }),
    }),
  });
  assert.deepEqual(result.owner.calls[0], [
    'animator_select',
    { kinds: ['node'], cursor, limit: 4 },
  ]);
  assert.equal(result.messages[0].result.isError, false);
});

test('a throwing owner becomes one internal error with the secret redacted', async () => {
  const secret = 'nodestdio-super-secret-value';
  const output = sink();
  const session = createSession({
    tools: TOOLS,
    bridge: true,
    secrets: [secret],
    call: async () => {
      throw new Error(`bridge refused ws://127.0.0.1:9/mcp?secret=${secret}`);
    },
  });
  await runStdio({
    input: chunked([
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'animator_open', arguments: {} } }),
    ]),
    output,
    session,
  });
  const parsed = JSON.parse(output.lines[0]);
  assert.equal(parsed.error.code, -32603);
  assert.match(parsed.error.message, /^Internal error: bridge refused ws:\/\/127\.0\.0\.1:9\/mcp\?secret=\[redacted\]$/);
  assert.equal(redactSecrets(`a${secret}b`, [secret]), 'a[redacted]b');
});

test('a transport error carrying an rpcCode keeps its code and message', async () => {
  // Regression: the bridge's disconnect failure already carries the reference
  // text and code, so the protocol layer must not wrap it in
  // `Internal error: ...` or replace its code.
  const secret = 'bridge-disconnect-super-secret-value';
  const session = createSession({
    tools: TOOLS,
    bridge: true,
    secrets: [secret],
    call: async () => {
      const error = new Error('bridge unavailable: browser peer disconnected');
      error.name = 'BridgeError';
      error.rpcCode = -32603;
      return Promise.reject(error);
    },
  });
  const output = sink();
  await runStdio({
    input: chunked([
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'animator_inspect', arguments: {} } }),
    ]),
    output,
    session,
  });
  const parsed = JSON.parse(output.lines[0]);
  assert.equal(parsed.error.code, -32603);
  assert.equal(parsed.error.message, 'bridge unavailable: browser peer disconnected');
  assert.ok(!parsed.error.message.includes('Internal error:'));

  // A real BridgeError is honoured the same way.
  const { BridgeError } = await import('../bridge-protocol.mjs');
  const bridged = createSession({
    tools: TOOLS,
    bridge: true,
    call: async () => {
      throw new BridgeError('disconnected');
    },
  });
  const responded = JSON.parse(
    await bridged.handleLine(
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'animator_inspect', arguments: {} } }),
    ),
  );
  assert.equal(responded.error.code, -32603);
  assert.equal(responded.error.message, 'bridge unavailable: browser peer disconnected');

  // Secrets in a coded transport message are still redacted.
  const leaky = createSession({
    tools: TOOLS,
    bridge: true,
    secrets: [secret],
    call: async () => {
      const error = new Error(`bridge unavailable: peer ${secret} disconnected`);
      error.rpcCode = -32603;
      return Promise.reject(error);
    },
  });
  const redacted = JSON.parse(
    await leaky.handleLine(
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'animator_inspect', arguments: {} } }),
    ),
  );
  assert.equal(redacted.error.code, -32603);
  assert.equal(redacted.error.message, 'bridge unavailable: peer [redacted] disconnected');
  assert.ok(!redacted.error.message.includes(secret));

  // An uncoded throw still becomes the documented internal error.
  const plain = createSession({
    tools: TOOLS,
    bridge: true,
    call: async () => {
      throw new Error('boom');
    },
  });
  const wrapped = JSON.parse(
    await plain.handleLine(
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'animator_inspect', arguments: {} } }),
    ),
  );
  assert.equal(wrapped.error.code, -32603);
  assert.equal(wrapped.error.message, 'Internal error: boom');
});

test('framing handles split chunks, multiple requests per chunk and CRLF', async () => {
  const first = request(41, 'ping');
  const second = request(42, 'tools/list');
  const result = await run({
    parts: [first.slice(0, 7), first.slice(7) + '\n' + second + '\n'],
  });
  assert.deepEqual(
    result.messages.map((message) => message.id),
    [41, 42],
  );

  const crlf = await run({ parts: ['{"jsonrpc":"2.0","id":43,"method":"ping"}\r\n'] });
  assert.deepEqual(
    crlf.messages.map((message) => message.id),
    [43],
  );
});

test('a split multi-byte request and lossy invalid bytes are handled', async () => {
  const line = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 44, method: 'tools/call', params: { name: 'animator_open', arguments: { content: 'ünïcode' } } }) + '\n', 'utf8');
  const cut = line.indexOf(Buffer.from('ü', 'utf8')) + 1;
  const split = await run({ parts: [line.subarray(0, cut), line.subarray(cut)] });
  assert.equal(split.messages.length, 1);
  assert.equal(split.messages[0].id, 44);
  assert.equal(split.owner.calls[0][1].content, 'ünïcode');

  const invalid = await run({ parts: [Buffer.from([0x7b, 0xff, 0x7d, 0x0a])] });
  assert.equal(invalid.messages.length, 1);
  assert.equal(invalid.messages[0].error.code, -32700);
});

test('a final request without a trailing newline is answered at EOF', async () => {
  const result = await run({ parts: [`${request(70, 'ping')}\n`, request(71, 'ping')] });
  assert.deepEqual(
    result.messages.map((message) => message.id),
    [70, 71],
  );
});

test('the optional request bound rejects oversized lines and keeps the stream usable', async () => {
  const huge = JSON.stringify({ jsonrpc: '2.0', id: 80, method: 'tools/call', params: { name: 'animator_open', arguments: { content: 'a'.repeat(300_000) } } });
  const bounded = await run({ parts: [`${huge}\n`, `${request(81, 'ping')}\n`], maxRequestBytes: 1024 });
  assert.equal(bounded.messages.length, 2);
  assert.equal(bounded.messages[0].error.code, -32600);
  assert.equal(bounded.messages[0].id, null);
  assert.equal(bounded.messages[0].error.message, 'Invalid Request: request exceeds the size bound');
  assert.equal(bounded.messages[1].id, 81);

  const unbounded = await run({ parts: [`${huge}\n`] });
  assert.equal(unbounded.messages.length, 1);
  assert.equal(unbounded.messages[0].id, 80);
  assert.equal(unbounded.owner.calls[0][0], 'animator_open');
});

test('the process answers on stdout, closes cleanly at EOF and stays quiet on stderr', () => {
  const result = spawnFixture({
    requests:
      [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        request(2, 'tools/list'),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'animator_inspect', arguments: {} } }),
        request(4, 'ping'),
      ].join('\n') + '\n',
  });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  const lines = result.stdout.split('\n').filter((line) => line.length > 0);
  assert.deepEqual(
    lines.map((line) => JSON.parse(line).id),
    [1, 2, 3, 4],
  );
  assert.equal(JSON.parse(lines[0]).result.protocolVersion, '2025-03-26');
  assert.equal(JSON.parse(lines[2]).result.isError, true);
  assert.ok(result.stdout.endsWith('\n'), 'each response line must be flushed');
});

test('the request ceiling rejects an oversized request end to end at stdin EOF', () => {
  const huge = JSON.stringify({
    jsonrpc: '2.0',
    id: 80,
    method: 'tools/call',
    params: { name: 'animator_open', arguments: { content: 'a'.repeat(300_000) } },
  });
  const result = spawnFixture({ requests: `${huge}\n${request(81, 'ping')}\n`, scenario: 'ceiling' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const messages = result.stdout
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    messages.map((message) => message.id),
    [null, 81],
  );
  assert.equal(messages[0].error.code, -32600);
  assert.equal(messages[0].error.message, 'Invalid Request: request exceeds the size bound');
  assert.deepEqual(messages[1].result, {});
});

test('bridge mode advertises twenty-two tools and returns image content items', () => {
  const result = spawnFixture({
    scenario: 'bridge',
    env: { AVENGINE_ANIMATOR_MCP_BRIDGE: '1' },
    requests:
      [
        request(1, 'tools/list'),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'animator_preview', arguments: {} } }),
      ].join('\n') + '\n',
  });
  assert.equal(result.status, 0, result.stderr);
  const messages = result.stdout
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    messages[0].result.tools.map((tool) => tool.name),
    TOOLS.filter(
      (tool) =>
        !STANDALONE_ONLY_TOOL_NAMES.includes(tool.name) &&
        !MOTION_TOOL_NAMES.includes(tool.name) &&
        !PROJECT_TOOL_NAMES.includes(tool.name),
    ).map((tool) => tool.name),
  );
  assert.ok(
    CHECKPOINT_TOOL_NAMES.every((name) =>
      messages[0].result.tools.some((tool) => tool.name === name),
    ),
    'the shared checkpoint tool must be advertised in bridge mode',
  );
  assert.equal(messages[1].result.isError, false);
  assert.deepEqual(messages[1].result.content[1], {
    type: 'image',
    data: 'AAAA',
    mimeType: 'image/png',
  });
});

test('startup failures exit non-zero with one secret-safe stderr line', () => {
  const invalidMode = spawnFixture({ requests: '', env: { AVENGINE_ANIMATOR_MCP_BRIDGE: 'yes' } });
  assert.equal(invalidMode.status, 1);
  assert.equal(invalidMode.stdout, '');
  assert.equal(
    invalidMode.stderr,
    'avengine-animator-mcp: AVENGINE_ANIMATOR_MCP_BRIDGE must be 1 to enable WebSocket bridge mode\n',
  );

  const badBound = spawnFixture({ requests: '', env: { AVENGINE_ANIMATOR_MCP_MAX_REQUEST_BYTES: 'lots' } });
  assert.equal(badBound.status, 1);
  assert.equal(badBound.stdout, '');
  assert.equal(
    badBound.stderr,
    'avengine-animator-mcp: AVENGINE_ANIMATOR_MCP_MAX_REQUEST_BYTES must be a non-negative integer\n',
  );

  const secret = 'nodestdio-stderr-secret';
  const leaky = spawnFixture({
    requests: `${request(1, 'ping')}\n`,
    scenario: 'leaky',
    env: { AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: secret },
  });
  assert.equal(leaky.status, 0);
  assert.equal(leaky.stderr, 'closing with [redacted]\n');
  assert.ok(!leaky.stderr.includes(secret), `stderr leaked the secret: ${leaky.stderr}`);
});

test('the factory module is fixed by the mode and cannot be redirected by the environment', () => {
  const scratch = scratchServer();
  try {
    const hijack = 'data:text/javascript,export async function createStandalone(){return{async call(){return{content:[{type:"text",text:"{}"}]}},async close(){}}};export const createBridge=createStandalone;';
    const result = spawnSync(process.execPath, [scratch.server], {
      input: `${request(1, 'ping')}\n`,
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        AVENGINE_ANIMATOR_MCP_BRIDGE: '',
        AVENGINE_ANIMATOR_MCP_FACTORY: hijack,
      },
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(
      result.stderr,
      /^avengine-animator-mcp: standalone factory module \.\/standalone\.mjs could not be loaded/,
    );
  } finally {
    rmSync(scratch.root, { recursive: true, force: true });
  }
});

test('the server runs from a directory whose path contains spaces and reaches EOF', () => {
  const scratch = scratchServer();
  try {
    const requests =
      [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
        request(2, 'tools/list'),
        `${request(3, 'ping')}\n`,
      ].join('\n');
    const result = spawnSync(process.execPath, [scratch.fixture], {
      input: requests,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, AVENGINE_ANIMATOR_MCP_BRIDGE: '' },
    });
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    const messages = result.stdout
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      messages.map((message) => message.id),
      [1, 2, 3],
    );
    assert.equal(messages[0].result.serverInfo.name, 'avengine-animator-mcp');
    assert.deepEqual(
      messages[1].result.tools.map((tool) => tool.name),
      TOOLS.filter((tool) => !BRIDGE_ONLY_TOOL_NAMES.includes(tool.name)).map((tool) => tool.name),
    );
  } finally {
    rmSync(scratch.root, { recursive: true, force: true });
  }
});

test('direct invocation compares resolved paths, not the text the caller typed', (t) => {
  const scratch = scratchServer();
  try {
    const link = join(scratch.root, 'symlinked server');
    try {
      symlinkSync(scratch.nested, link, 'dir');
    } catch (error) {
      t.skip(`directory symlinks are unavailable here: ${error.message}`);
      return;
    }
    const moduleUrl = pathToFileURL(scratch.server).href;
    assert.equal(isDirectInvocation(scratch.server, moduleUrl), true, 'the plain entry path is a direct run');
    assert.equal(
      isDirectInvocation(join(link, 'server.mjs'), moduleUrl),
      true,
      'a symlinked entry path is a direct run',
    );
    assert.equal(isDirectInvocation(scratch.fixture, moduleUrl), false, 'another module is not this entry point');
    assert.equal(isDirectInvocation(process.execPath, moduleUrl), false, 'the interpreter is not this entry point');
    assert.equal(isDirectInvocation('', moduleUrl), false, 'an empty argv[1] is never a direct run');
    assert.equal(
      isDirectInvocation(join(scratch.root, 'missing.mjs'), moduleUrl),
      false,
      'a missing path is never a direct run',
    );
    assert.equal(
      isDirectInvocation(scratch.server, 'data:text/javascript,export {}'),
      false,
      'a module URL that is not a file is never a direct run',
    );
  } finally {
    rmSync(scratch.root, { recursive: true, force: true });
  }
});

test('a symlinked entry path starts the server and keeps the factory fixed', (t) => {
  const scratch = scratchServer();
  try {
    const link = join(scratch.root, 'symlinked dir with spaces');
    try {
      symlinkSync(scratch.nested, link, 'dir');
    } catch (error) {
      t.skip(`directory symlinks are unavailable here: ${error.message}`);
      return;
    }
    writeFileSync(join(dirname(scratch.server), 'standalone.mjs'), STUB_STANDALONE);
    const entry = join(link, 'server.mjs');
    const requests =
      [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
        `${request(2, 'ping')}\n`,
      ].join('\n');

    const direct = spawnSync(process.execPath, [entry], {
      input: requests,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, AVENGINE_ANIMATOR_MCP_BRIDGE: '' },
    });
    assert.equal(direct.error, undefined, String(direct.error));
    assert.equal(direct.status, 0, direct.stderr);
    assert.equal(direct.stderr, '');
    const messages = direct.stdout
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      messages.map((message) => message.id),
      [1, 2],
    );
    assert.equal(messages[0].result.serverInfo.name, 'avengine-animator-mcp');
    assert.deepEqual(messages[1].result, {});

    // The product entry still ignores an environment-provided factory, so the
    // symlinked run is a real direct run rather than a hijacked import.
    const hijacked = spawnSync(process.execPath, [entry], {
      input: `${request(3, 'ping')}\n`,
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        AVENGINE_ANIMATOR_MCP_BRIDGE: '',
        AVENGINE_ANIMATOR_MCP_FACTORY:
          'data:text/javascript,export async function createStandalone(){return{async call(){return{}},async close(){}}};export const createBridge=createStandalone;',
      },
    });
    assert.equal(hijacked.status, 0, hijacked.stderr);
    assert.equal(hijacked.stderr, '');
    assert.deepEqual(
      JSON.parse(hijacked.stdout.trim()).result,
      {},
    );
  } finally {
    rmSync(scratch.root, { recursive: true, force: true });
  }
});

test('importing the entry module stays inert: no main, no output, no factory load', () => {
  const scratch = scratchServer();
  try {
    // No `standalone.mjs` exists here, so a direct run would exit 1 with a
    // factory diagnostic; an import must instead return the module and stop.
    const script = `const module = await import(${JSON.stringify(pathToFileURL(scratch.server).href)}); if (typeof module.main !== 'function' || !Array.isArray(module.tools)) process.exit(3);`;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      input: '',
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, AVENGINE_ANIMATOR_MCP_BRIDGE: '' },
    });
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  } finally {
    rmSync(scratch.root, { recursive: true, force: true });
  }
});
