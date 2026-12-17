// Focused standalone MCP checks for effective rotation limits.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store an agent reaches over this surface.
// `animator_inspect { mode: "limits" }` reads the sampler's own intervals for
// one node, so a client never reimplements the clamp or its full-turn-aware
// acceptance predicate.
//
// Coverage:
//
//   1. a static read lists only the node's entries in document order and
//      distinguishes disabled, full-turn nonrestricting, partial and unkeyed
//      entries, while an unknown node is an empty list rather than an error;
//   2. a clip-local read resolves a keyed influence curve and echoes the clip
//      and time it selected;
//   3. `rotation_rad` values are raw authored radians: inclusive endpoints and
//      one full-turn equivalent are accepted, a value just outside a bound is
//      not, and a full-turn span accepts everything;
//   4. a `clip` or `time_s` supplied alone is refused, malformed arguments and
//      unknown fields stay `parse_error`, and every read leaves the revision
//      and document exactly where they were.
//
// Run with: node --test animator/mcp/tests/standalone-rotation-limits.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const CLIP = "aim_cycle";
const NODE = "limb";
const TAU = Math.PI * 2;

const node = (id, parent, rotation_rad) => ({
  id,
  name: id,
  parent,
  rest: {
    translation: { x: 0, y: 0 },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  },
  local: {
    translation: { x: 0, y: 0 },
    rotation_rad,
    scale: { x: 1, y: 1 },
  },
  length: 1,
});

const limit = (id, min_rad, max_rad, blend, enabled) => ({
  id,
  name: id,
  enabled,
  blend,
  kind: { kind: "rotation_limit", node: NODE, min_rad, max_rad },
});

/// One node with every `rotation_limit` shape the reader distinguishes, and a
/// clip whose influence curve keys the last entry.
const document = () => ({
  schema_version: 2,
  name: "rotation_limit_mcp",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: { nodes: [node("root", null, 0), node(NODE, "root", 0.75)] },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  layers: [
    { id: "base", name: "Base", visible: true, locked: false, mask: null },
  ],
  constraints: [
    limit("tight", -0.5, 0.5, 1, true),
    limit("off", -1, 1, 1, false),
    limit("turn", -Math.PI, Math.PI, 1, true),
    limit("half", -0.25, 0.25, 0.25, true),
    limit("aim", -1.5, 1.5, 0, true),
  ],
  clips: [
    {
      id: CLIP,
      name: "Aim Cycle",
      duration_s: 1,
      looping: false,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      influence_tracks: [
        {
          constraint: "aim",
          keys: [
            { time_s: 0, value: 0, interpolation: { mode: "linear" } },
            { time_s: 0.5, value: 1, interpolation: { mode: "linear" } },
            { time_s: 1, value: 0.25, interpolation: { mode: "linear" } },
          ],
        },
      ],
      events: [],
    },
  ],
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const failureOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const closeTo = (actual, expected, tolerance, context) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${context}: expected ${expected}, got ${actual}`,
  );
};

describe("standalone effective rotation limits", () => {
  let tools;

  before(async () => {
    tools = composeTargets(await createStandalone());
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

  /// `animator_inspect` in its read-only limits mode.
  const limits = async (args) =>
    envelopeOf(await tools.call("animator_inspect", { mode: "limits", ...args }));

  test("a static read distinguishes every rotation-limit shape", async () => {
    const read = await limits({ node: NODE });
    assert.deepEqual(Object.keys(read).sort(), ["limits", "node", "ok", "revision"]);
    assert.equal(read.ok, true);
    assert.equal(read.revision, 0);
    assert.equal(read.node, NODE);
    assert.equal(read.limits.length, 5);

    const ids = read.limits.map((entry) => entry.constraint);
    assert.deepEqual(ids, ["tight", "off", "turn", "half", "aim"]);
    const indices = read.limits.map((entry) => entry.document_index);
    assert.deepEqual(indices, [0, 1, 2, 3, 4]);

    const [tight, off, turn, half, aim] = read.limits;
    // Enforced: enabled, fully influenced and inside one full turn.
    assert.deepEqual(
      {
        min_rad: tight.min_rad,
        max_rad: tight.max_rad,
        enabled: tight.enabled,
        influence: tight.influence,
        keyed: tight.keyed,
        span_inside_one_turn: tight.span_inside_one_turn,
        enforced: tight.enforced,
      },
      {
        min_rad: -0.5,
        max_rad: 0.5,
        enabled: true,
        influence: 1,
        keyed: false,
        span_inside_one_turn: true,
        enforced: true,
      },
    );
    // Disabled: still listed, with the authored interval and zero influence.
    assert.equal(off.enabled, false);
    assert.equal(off.influence, 0);
    assert.equal(off.enforced, false);
    // Full-turn nonrestricting: valid, but the solver skips the clamp.
    assert.equal(turn.span_inside_one_turn, false);
    assert.equal(turn.enforced, false);
    // Partial: applied at a quarter influence, so not enforced.
    assert.equal(half.enabled, true);
    assert.equal(half.influence, 0.25);
    assert.equal(half.keyed, false);
    assert.equal(half.enforced, false);
    // Keyed only when a clip is named; without one the entry reads `blend`.
    assert.equal(aim.influence, 0);
    assert.equal(aim.keyed, false);
    assert.equal(aim.enforced, false);

    // A node nobody targets is an empty read rather than an error.
    const unknown = await limits({ node: "nope" });
    assert.deepEqual(unknown, { ok: true, revision: 0, node: "nope", limits: [] });

    // Another node's limits never leak into a read.
    assert.deepEqual((await limits({ node: "root" })).limits, []);
  });

  test("a clip-local read resolves a keyed influence curve", async () => {
    const full = await limits({ node: NODE, clip: CLIP, time_s: 0.5 });
    assert.equal(full.ok, true);
    assert.equal(full.revision, 0);
    assert.equal(full.clip, CLIP);
    assert.equal(full.time_s, 0.5);
    const aim = full.limits[4];
    assert.equal(aim.keyed, true);
    assert.equal(aim.influence, 1);
    assert.equal(aim.enforced, true);

    const quarter = await limits({ node: NODE, clip: CLIP, time_s: 1 });
    assert.equal(quarter.limits[4].keyed, true);
    closeTo(quarter.limits[4].influence, 0.25, 1e-12, "quarter key");
    assert.equal(quarter.limits[4].enforced, false);

    const zero = await limits({ node: NODE, clip: CLIP, time_s: 0 });
    assert.equal(zero.limits[4].influence, 0);
    assert.equal(zero.limits[4].enforced, false);
  });

  test("rotation_rad is raw authored radians with inclusive full-turn bounds", async () => {
    const epsilon = 1e-9;
    for (const [rotation_rad, accepts] of [
      [-0.5, true],
      [0.5, true],
      [0.5 + TAU, true],
      [-0.5 - epsilon, false],
      [0.500000001, false],
    ]) {
      const read = await limits({ node: NODE, rotation_rad });
      assert.equal(read.rotation_rad, rotation_rad);
      assert.equal(read.limits[0].accepts, accepts, `tight at ${rotation_rad}`);
      // A full-turn span accepts every angle, matching the skipped clamp.
      assert.equal(read.limits[2].accepts, true);
    }

    // Angle units are radians, not degrees: 90 is far outside -0.5..=0.5.
    const degrees = await limits({ node: NODE, rotation_rad: 90 });
    assert.equal(degrees.limits[0].accepts, false);
    // The acceptance answer is only present when an angle was asked for.
    assert.equal(Object.hasOwn((await limits({ node: NODE })).limits[0], "accepts"), false);
  });

  test("selection errors keep the revision and the document unchanged", async () => {
    const before = await snapshot();

    const clipOnly = failureOf(
      await tools.call("animator_inspect", { mode: "limits", node: NODE, clip: CLIP }),
    );
    assert.equal(clipOnly.ok, false);
    assert.equal(clipOnly.revision, 0);
    assert.deepEqual(clipOnly.error, {
      code: "invalid_argument",
      message: "clip and time_s must be provided together",
    });
    const timeOnly = failureOf(
      await tools.call("animator_inspect", { mode: "limits", node: NODE, time_s: 0.5 }),
    );
    assert.equal(timeOnly.error.code, "invalid_argument");

    const missingNode = failureOf(
      await tools.call("animator_inspect", { mode: "limits" }),
    );
    assert.equal(missingNode.error.code, "parse_error");
    assert.match(missingNode.error.message, /missing field `node`/);
    const unknownField = failureOf(
      await tools.call("animator_inspect", {
        mode: "limits",
        node: NODE,
        angle_deg: 90,
      }),
    );
    assert.equal(unknownField.error.code, "parse_error");
    assert.match(unknownField.error.message, /unknown field `angle_deg`/);
    const wrongMode = failureOf(
      await tools.call("animator_inspect", { mode: "limits", node: 3 }),
    );
    assert.equal(wrongMode.error.code, "parse_error");

    // Reads never write: the revision, document and other modes are unchanged,
    // and a later edit at the same base revision is still accepted.
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(
      envelopeOf(await tools.call("animator_inspect", { mode: "order" })).revision,
      0,
    );
    const applied = envelopeOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: { type: "update_constraint", id: "off", enabled: true },
      }),
    );
    assert.deepEqual(applied, { ok: true, revision: 1 });
  });
});
