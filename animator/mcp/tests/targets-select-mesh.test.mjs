// Mesh weight pages through the composed `animator_select` surface.
//
// `server.mjs` composes `animator_select` from one `animator_inspect`
// snapshot, so the mesh query fields (`slot`, `attachment`, `vertices`,
// `cursor`) only work when the wrapper forwards them to `selectTargets`. These
// checks cover that routing end to end without Cargo or a browser:
//
//   1. the wrapper over a recording stub owner: field routing, weight and lock
//      cells, cursor pagination, refusals, a stale `base_revision` and the
//      response bound on a mesh with many influences;
//   2. the real standalone store over the committed WebAssembly package: the
//      same query reads weights and locks the store itself serialises;
//   3. the real loopback bridge with a simulated browser peer forwarding to a
//      real standalone store, so a mesh page also works through the bridge.
//
// Run with: node --test animator/mcp/tests/targets-select-mesh.test.mjs

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { Peer, TEST_ORIGIN, TEST_SECRET } from './bridge-peer.mjs';
import { createBridge } from '../bridge.mjs';
import { composeTargets } from '../server.mjs';
import { MAX_MESH_BONE_CELLS, selectTargets } from '../targets.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const orbitJson = await readFile(join(repoRoot, 'animator/editor/demo/orbit.json'), 'utf8');

const SLOT = 'slot.thigh.L';
const ATTACHMENT = 'orbit.thigh.L';
const VERTICES = 4;
const BONES = ['thigh.L', 'shin.L'];

const bodyOf = (result) => JSON.parse(result.content[0].text);
const indicesOf = (body) => body.mesh.vertices.map((vertex) => vertex.index);
const weightOf = (body, vertex, bone) =>
  body.mesh.vertices
    .find((entry) => entry.index === vertex)
    .weights.find((cell) => cell.bone === bone).weight;
const lockedOf = (body, vertex, bone) =>
  body.mesh.vertices
    .find((entry) => entry.index === vertex)
    .weights.find((cell) => cell.bone === bone).locked;

/// Orbit's first slot replaced by a four-vertex weighted quad over two bones.
///
/// Weights are `thigh.L = [1, 1, 0.5, 0.5]` and `shin.L = [0, 0, 0.5, 0.5]`,
/// so every vertex sums to 1, and a lock on `thigh.L` at vertex 2 pins a known
/// value. The document is a JSON string because that is what `animator_open`
/// accepts.
const meshDocumentJson = () => {
  const document = JSON.parse(orbitJson);
  document.schema_version = 2;
  const slot = document.skins[0].slots.find((candidate) => candidate.slot === SLOT);
  slot.attachments = [
    {
      id: ATTACHMENT,
      name: 'Thigh Mesh',
      pivot: { offset: { x: 0, y: -19 }, rotation_rad: 0 },
      kind: {
        kind: 'mesh',
        asset: 'hero_body',
        vertices: [
          { x: -1, y: -1 },
          { x: 1, y: -1 },
          { x: 1, y: 1 },
          { x: -1, y: 1 },
        ],
        uvs: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
        triangles: [
          [0, 1, 2],
          [0, 2, 3],
        ],
        bone_influences: [
          { bone: 'thigh.L', weights: [1, 1, 0.5, 0.5] },
          { bone: 'shin.L', weights: [0, 0, 0.5, 0.5] },
        ],
        bone_weight_locks: [{ bone: 'thigh.L', vertices: [2, 3] }],
      },
    },
  ];
  return JSON.stringify(document);
};

/// A mesh with `vertexCount` vertices and `boneCount` influences, where bone 0
/// owns the whole weight so every vertex still sums to 1. Used for the response
/// bound: the vertex count is not the only thing that can grow.
const wideMeshDocument = ({ vertexCount = 300, boneCount = 300 } = {}) => ({
  skins: [
    {
      slots: [
        {
          slot: SLOT,
          attachments: [
            {
              id: ATTACHMENT,
              kind: {
                kind: 'mesh',
                vertices: Array.from({ length: vertexCount }, () => ({ x: 0, y: 0 })),
                bone_influences: Array.from({ length: boneCount }, (_, bone) => ({
                  bone: `bone.${bone}`,
                  weights: Array.from({ length: vertexCount }, () => (bone === 0 ? 1 : 0)),
                })),
                bone_weight_locks: [{ bone: 'bone.1', vertices: [0, 1] }],
              },
            },
          ],
        },
      ],
    },
  ],
});

/// The same `{ call, close }` contract as a document owner, with a call log.
function stubOwner(document) {
  const calls = [];
  const state = { document, revision: 3 };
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
      throw new Error(`stub owner received unexpected tool ${name}`);
    },
    async close() {},
  };
}

test('the wrapper forwards every mesh query field to selectTargets', async () => {
  const document = wideMeshDocument({ vertexCount: 6, boneCount: 2 });
  const owner = stubOwner(document);
  const composed = composeTargets(owner);

  const result = await composed.call('animator_select', {
    base_revision: 3,
    slot: SLOT,
    attachment: ATTACHMENT,
    vertices: [3, 1],
    limit: 1,
    cursor: 0,
  });
  assert.equal(result.isError, false);
  const body = bodyOf(result);
  assert.equal(body.ok, true);
  assert.equal(body.revision, 3);
  assert.deepEqual(indicesOf(body), [1]);
  assert.equal(body.mesh.next_cursor, 2);
  assert.equal(body.truncated, true);
  assert.deepEqual(owner.calls.map((entry) => entry.name), ['animator_inspect']);

  const refused = bodyOf(await composed.call('animator_select', { attachment: ATTACHMENT, bogus: 1 }));
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, 'invalid_argument');
  assert.equal(owner.state.revision, 3);
});

test('weight pages carry one weight and lock flag per returned cell', async () => {
  const composed = composeTargets(stubOwner(JSON.parse(meshDocumentJson())));
  const result = await composed.call('animator_select', {
    attachment: ATTACHMENT,
    slot: SLOT,
    limit: 2,
  });
  const document = bodyOf(result);

  assert.equal(result.isError, false);
  assert.equal(document.mesh.vertex_count, VERTICES);
  assert.equal(document.mesh.bone_count, BONES.length);
  assert.equal(document.mesh.locked_cell_count, 2);
  assert.deepEqual(indicesOf(document), [0, 1]);
  assert.equal(document.mesh.next_cursor, 2);
  assert.equal(weightOf(document, 1, 'shin.L'), 0);
  assert.equal(lockedOf(document, 0, 'thigh.L'), false);

  const second = bodyOf(
    await composed.call('animator_select', { attachment: ATTACHMENT, cursor: 2, limit: 2 }),
  );
  assert.deepEqual(indicesOf(second), [2, 3]);
  assert.equal(second.mesh.next_cursor, null);
  assert.equal(second.truncated, false);
  assert.equal(weightOf(second, 2, 'shin.L'), 0.5);
  assert.equal(lockedOf(second, 2, 'thigh.L'), true);
  assert.equal(lockedOf(second, 3, 'shin.L'), false);
});

test('mesh refusals and stale revisions never reach a write', async () => {
  const owner = stubOwner(JSON.parse(meshDocumentJson()));
  const composed = composeTargets(owner);

  const outOfRange = bodyOf(
    await composed.call('animator_select', { attachment: ATTACHMENT, vertices: [4] }),
  );
  assert.equal(outOfRange.ok, false);
  assert.equal(outOfRange.error.code, 'invalid_value');
  assert.deepEqual(outOfRange.error.details, { path: 'query.vertices', vertex: 4, vertex_count: 4 });

  const missing = bodyOf(await composed.call('animator_select', { attachment: 'orbit.missing' }));
  assert.equal(missing.error.code, 'not_found');

  const combined = bodyOf(
    await composed.call('animator_select', { attachment: ATTACHMENT, kinds: ['node'] }),
  );
  assert.equal(combined.error.code, 'invalid_argument');

  const stale = bodyOf(
    await composed.call('animator_select', { base_revision: 2, attachment: ATTACHMENT }),
  );
  assert.equal(stale.ok, false);
  assert.equal(stale.error.code, 'revision_conflict');
  assert.equal(stale.revision, 3);
  assert.equal(stale.error.expected, 3);
  assert.equal(stale.error.actual, 2);

  assert.deepEqual(owner.calls.map((entry) => entry.name), [
    'animator_inspect',
    'animator_inspect',
    'animator_inspect',
    'animator_inspect',
  ]);
});

test('a mesh with many influences is narrowed into bounded pages', async () => {
  const vertexCount = 300;
  const boneCount = 300;
  const document = wideMeshDocument({ vertexCount, boneCount });
  const composed = composeTargets(stubOwner(document));

  const first = await composed.call('animator_select', {
    attachment: ATTACHMENT,
    slot: SLOT,
    limit: 512,
  });
  const body = bodyOf(first);
  assert.equal(body.ok, true);
  // 512 vertices times 300 influences would be 153600 cells; the page is
  // narrowed so the whole reply stays inside MAX_MESH_BONE_CELLS.
  const pageSize = Math.min(512, Math.floor(MAX_MESH_BONE_CELLS / boneCount));
  assert.equal(body.mesh.vertices.length, pageSize);
  assert.ok(body.mesh.vertices.length * boneCount <= MAX_MESH_BONE_CELLS);
  assert.equal(body.mesh.next_cursor, pageSize);
  assert.equal(body.truncated, true);
  assert.ok(first.content[0].text.length < 1_000_000, 'reply stays under one megabyte');
  assert.equal(body.mesh.bone_count, boneCount);
  assert.equal(body.mesh.locked_cell_count, 2);

  // Paging still walks every vertex exactly once and stops on the same bound.
  const seen = [];
  let cursor = 0;
  let pages = 0;
  for (;;) {
    const page = bodyOf(
      await composed.call('animator_select', { attachment: ATTACHMENT, limit: 512, cursor }),
    );
    assert.ok(page.mesh.vertices.length <= pageSize);
    assert.ok(page.mesh.vertices.length * boneCount <= MAX_MESH_BONE_CELLS);
    seen.push(...indicesOf(page));
    pages += 1;
    if (page.mesh.next_cursor === null) break;
    assert.ok(page.mesh.next_cursor > cursor);
    cursor = page.mesh.next_cursor;
  }
  assert.equal(seen.length, vertexCount);
  assert.deepEqual(seen, Array.from({ length: vertexCount }, (_, index) => index));
  assert.equal(pages, Math.ceil(vertexCount / pageSize));
});

test('the standalone store answers the same mesh page through the wrapper', async (t) => {
  const { createStandalone } = await import('../standalone.mjs');
  const store = await createStandalone();
  t.after(async () => {
    await store.close();
  });
  const opened = bodyOf(await store.call('animator_open', { content: meshDocumentJson() }));
  assert.equal(opened.ok, true);
  assert.equal(opened.revision, 0);

  const composed = composeTargets(store);
  const result = await composed.call('animator_select', {
    base_revision: 0,
    attachment: ATTACHMENT,
    slot: SLOT,
    limit: 2,
  });
  assert.equal(result.isError, false);
  const body = bodyOf(result);
  assert.equal(body.ok, true);
  assert.equal(body.revision, 0);
  assert.equal(body.mesh.attachment, ATTACHMENT);
  assert.equal(body.mesh.slot, SLOT);
  assert.equal(body.mesh.vertex_count, VERTICES);
  assert.deepEqual(indicesOf(body), [0, 1]);
  assert.equal(body.mesh.next_cursor, 2);
  assert.equal(lockedOf(body, 0, 'thigh.L'), false);
  assert.equal(weightOf(body, 1, 'shin.L'), 0);

  const rest = bodyOf(
    await composed.call('animator_select', { attachment: ATTACHMENT, cursor: 2, limit: 2 }),
  );
  assert.deepEqual(indicesOf(rest), [2, 3]);
  assert.equal(rest.mesh.next_cursor, null);
  assert.equal(lockedOf(rest, 2, 'thigh.L'), true);
  assert.equal(weightOf(rest, 3, 'shin.L'), 0.5);
  // Reading never wrote, so the revision still matches the opened document.
  const snapshot = bodyOf(await store.call('animator_inspect', { mode: 'snapshot' }));
  assert.equal(snapshot.revision, 0);
  // The pure helper and the composed surface agree on the same document shape.
  assert.deepEqual(
    selectTargets(JSON.parse(meshDocumentJson()), { attachment: ATTACHMENT, limit: 2 }).mesh,
    body.mesh,
  );
});

test('a mesh page crosses the loopback bridge as one inspect call', async (t) => {
  const { createStandalone } = await import('../standalone.mjs');
  const store = await createStandalone();
  t.after(async () => {
    await store.close();
  });
  const opened = bodyOf(await store.call('animator_open', { content: meshDocumentJson() }));
  assert.equal(opened.ok, true);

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
      forwarded.push({ name: message.name, arguments: message.arguments });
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
  const result = await composed.call('animator_select', {
    attachment: ATTACHMENT,
    slot: SLOT,
    vertices: [3, 2],
    limit: 1,
  });
  assert.equal(result.isError, false);
  const body = bodyOf(result);
  assert.equal(body.ok, true);
  assert.deepEqual(indicesOf(body), [2]);
  assert.equal(body.mesh.next_cursor, 3);
  assert.equal(lockedOf(body, 2, 'thigh.L'), true);
  assert.equal(weightOf(body, 2, 'shin.L'), 0.5);

  assert.deepEqual(forwarded.map((entry) => entry.name), ['animator_inspect']);
  assert.deepEqual(forwarded[0].arguments, { mode: 'snapshot' });
});
