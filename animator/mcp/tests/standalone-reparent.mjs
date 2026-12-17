// Focused standalone MCP checks for the reparent command.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests drive the real WebAssembly store a client reaches over this surface:
// `animator_apply` routes `set_node_parent` into the Rust document store and
// `animator_sample` measures the moved node's world before and after.
//
// Coverage:
//
//   1. a clip that animates only the ancestors keeps the moved node and its
//      child at every reference frame, and the previously unkeyed node gains a
//      three-channel track there;
//   2. self-parent, cycle, missing parent and a required shear are refused
//      with the documented code and leave the revision and document untouched;
//   3. undo and redo replay the parent, `local`, `rest` and key writes as one
//      step;
//   4. a reopened snapshot still samples the preserved worlds.
//
// Run with: node --test animator/mcp/tests/standalone-reparent.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const CLIP = "sway";
const TOLERANCE = 1e-9;
const TIMES = [0, 0.25, 0.5, 0.75, 1];

const trs = (x, y, rotation_rad = 0, sx = 1, sy = 1) => ({
  translation: { x, y },
  rotation_rad,
  scale: { x: sx, y: sy },
});

const node = (id, parent, rest, length = null) => ({
  id,
  name: id,
  parent,
  rest,
  local: rest,
  length,
});

/// A v1 rig whose clip keys only `root` and `chest`; `arm` and `forearm` stay
/// unkeyed so a hierarchy edit can only stay exact by re-solving them.
const document = () => ({
  schema_version: 1,
  name: "reparent_mcp",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: {
    nodes: [
      node("root", null, trs(0, 0)),
      node("chest", "root", trs(0, 1), 1),
      node("arm", "chest", trs(1, 0.4, 0.3), 1),
      node("forearm", "arm", trs(1, 0, 0.2), 0.8),
      // Rotated, non-uniformly scaled: a rotated child local needs shear here.
      node("anchor", "root", trs(0, -1, 0.7, 2, 1)),
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  masks: [],
  clips: [
    {
      id: CLIP,
      name: "Sway",
      duration_s: 1,
      looping: false,
      mask: null,
      transform_tracks: [
        {
          node: "root",
          translation: [
            { time_s: 0, value: { x: 0, y: 0 }, interpolation: { mode: "linear" } },
            { time_s: 0.5, value: { x: 0.3, y: 0 }, interpolation: { mode: "linear" } },
            { time_s: 1, value: { x: 0, y: 0 }, interpolation: { mode: "linear" } },
          ],
          rotation: [
            { time_s: 0, value: 0, interpolation: { mode: "linear" } },
            { time_s: 0.5, value: 0.2, interpolation: { mode: "linear" } },
            { time_s: 1, value: 0, interpolation: { mode: "linear" } },
          ],
          scale: [],
        },
        {
          node: "chest",
          translation: [],
          rotation: [
            { time_s: 0, value: 0, interpolation: { mode: "linear" } },
            { time_s: 0.25, value: -0.15, interpolation: { mode: "linear" } },
            { time_s: 0.75, value: 0.15, interpolation: { mode: "linear" } },
            { time_s: 1, value: 0, interpolation: { mode: "linear" } },
          ],
          scale: [],
        },
      ],
      attachment_tracks: [],
      draw_order_tracks: [],
      influence_tracks: [],
    },
  ],
  layers: [],
  constraints: [],
  textures: {},
  poses: [],
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const refusalOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

describe("standalone reparent command", () => {
  let store;
  let tools;

  before(async () => {
    store = await createStandalone();
    tools = composeTargets(store);
  });

  after(async () => {
    await tools.close();
  });

  beforeEach(async () => {
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(document()) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));
  const apply = async (baseRevision, command) =>
    envelopeOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));
  const refusal = async (baseRevision, command) =>
    refusalOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const reparent = (baseRevision, node, parent) =>
    apply(baseRevision, { type: "set_node_parent", node, parent });

  const worldsAt = async (timeS) => {
    const sampled = envelopeOf(
      await tools.call("animator_sample", { clip: CLIP, skin: "default", time_s: timeS }),
    );
    return new Map(sampled.sample.nodes.map((entry) => [entry.id, entry.world]));
  };

  const worlds = async () => {
    const result = new Map();
    for (const time of TIMES) result.set(time, await worldsAt(time));
    return result;
  };

  const maxDelta = (before, after) => {
    let worst = 0;
    for (const time of TIMES) {
      for (const id of ["arm", "forearm"]) {
        const left = before.get(time).get(id);
        const right = after.get(time).get(id);
        for (const key of ["m11", "m12", "m21", "m22", "tx", "ty"]) {
          worst = Math.max(worst, Math.abs(left[key] - right[key]));
        }
      }
    }
    return worst;
  };

  test("an ancestor-only clip keeps worlds and gains a compensated track", async () => {
    const before = await worlds();
    assert.deepEqual(await reparent(0, "arm", "root"), { ok: true, revision: 1 });
    const after = await worlds();
    const measured = maxDelta(before, after);
    assert.ok(measured <= TOLERANCE, `reparent moved the arm by ${measured}`);

    const moved = (await snapshot()).document.clips[0].transform_tracks.find(
      (track) => track.node === "arm",
    );
    assert.ok(moved !== undefined, "the unkeyed arm gained a track");
    for (const channel of ["translation", "rotation", "scale"]) {
      assert.deepEqual(
        moved[channel].map((key) => key.time_s),
        TIMES,
        `${channel} keys every ancestor reference frame`,
      );
    }
  });

  test("self-parent, cycle, missing parent and shear leave no trace", async () => {
    const original = (await snapshot()).document;
    const cases = [
      ["arm", "arm", "invalid_argument"],
      ["chest", "forearm", "invalid_argument"],
      ["chest", "missing", "unknown_id"],
      ["arm", "anchor", "invalid_argument"],
    ];
    for (const [child, parent, code] of cases) {
      const error = await refusal(0, { type: "set_node_parent", node: child, parent });
      assert.equal(error.error.code, code, `${child} -> ${parent}`);
    }
    const current = envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(current.revision, 0);
    assert.deepEqual(current.document, original, "the document is untouched");
  });

  test("undo and redo replay the hierarchy and key writes as one step", async () => {
    const before = await worlds();
    const original = (await snapshot()).document;
    assert.deepEqual(await reparent(0, "arm", "root"), { ok: true, revision: 1 });
    const moved = (await snapshot()).document;
    const movedWorlds = await worlds();
    assert.ok(maxDelta(before, movedWorlds) <= TOLERANCE);

    assert.deepEqual(envelopeOf(await tools.call("animator_undo", { base_revision: 1 })), {
      ok: true,
      revision: 2,
    });
    assert.deepEqual((await snapshot()).document, original, "undo restores one step");
    assert.ok(maxDelta(before, await worlds()) <= TOLERANCE);

    assert.deepEqual(envelopeOf(await tools.call("animator_redo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    assert.deepEqual((await snapshot()).document, moved, "redo replays the whole edit");
    assert.ok(maxDelta(before, await worlds()) <= TOLERANCE);
  });

  test("a reopened snapshot keeps the preserved worlds", async () => {
    const before = await worlds();
    assert.deepEqual(await reparent(0, "arm", "root"), { ok: true, revision: 1 });
    const saved = (await snapshot()).document;
    const reopened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(saved) }),
    );
    assert.equal(reopened.ok, true);
    const reloaded = (await snapshot()).document;
    const savedNode = saved.skeleton.nodes.find((entry) => entry.id === "arm");
    const reloadedNode = reloaded.skeleton.nodes.find((entry) => entry.id === "arm");
    assert.equal(reloadedNode.parent, "root", "the new parent persists");
    assert.deepEqual(reloadedNode.rest, savedNode.rest, "the compensated bind pose persists");
    assert.deepEqual(reloadedNode.local, savedNode.local, "the compensated local persists");
    // JSON round-tripping may move an f64 by one ulp, so the witness is the
    // sampled world, not document byte equality.
    assert.ok(maxDelta(before, await worlds()) <= TOLERANCE);
  });
});
