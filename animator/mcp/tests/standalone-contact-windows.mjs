// Focused standalone MCP checks for bounded temporal contact windows.
//
// `animator_inspect { mode: "contact_windows", clip }` reuses authored contact
// metadata and the shared authored sampler: `foot_lock` intervals stay explicit
// and a stationary contact or support point becomes an inferred window, while a
// point with no such evidence is reported as unsupported instead of guessed.
// The read never samples through constraints, never mutates and never reads an
// annotation.
//
// Run with: node --test animator/mcp/tests/standalone-contact-windows.mjs

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const node = (id, parent) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length: 1,
});

const key = (time_s, y) => ({
  time_s,
  value: { x: 0, y },
  interpolation: { mode: "linear" },
});

const track = (id, keys) => ({
  node: id,
  translation: keys,
  rotation: [],
  scale: [],
});

// A two-second clip: `foot` is planted for the first half second and then
// lifts, while `wrist` moves continuously for the whole clip.
const document = () => ({
  schema_version: 2,
  name: "contact_windows",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: {
    nodes: [
      node("root", null),
      node("foot", "root"),
      node("hand", "root"),
      node("wrist", "hand"),
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  clips: [
    {
      id: "step",
      name: "Step",
      duration_s: 2,
      looping: false,
      mask: null,
      transform_tracks: [
        track("foot", [key(0, 0), key(0.5, 0), key(0.75, 0.6), key(1, 1.2), key(2, 2)]),
        track("wrist", [key(0, 0), key(2, 2)]),
      ],
      attachment_tracks: [],
      draw_order_tracks: [],
      influence_tracks: [],
    },
  ],
  constraints: [
    {
      id: "hand_lock",
      name: "hand_lock",
      enabled: true,
      blend: 1,
      kind: {
        kind: "foot_lock",
        node: "hand",
        anchor: { x: 0, y: 0 },
        windows: [{ start_s: 0.25, end_s: 1 }],
      },
    },
  ],
  contact_points: [
    { id: "toe", node: "foot", kind: "contact", local: { x: 0, y: 0 } },
    { id: "palm", node: "hand", kind: "support", local: { x: 0, y: 0 } },
    { id: "sway", node: "wrist", kind: "contact", local: { x: 0, y: 0 } },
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

describe("standalone contact window inspection", () => {
  let tools;

  before(async () => {
    tools = composeTargets(await createStandalone());
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(document()) }),
    );
    assert.equal(opened.revision, 0);
  });

  after(async () => {
    await tools.close();
  });

  const inspect = async (args) =>
    envelopeOf(await tools.call("animator_inspect", { mode: "contact_windows", ...args }));
  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));

  test("separates explicit and inferred windows and reports unsupported points", async () => {
    const before = await snapshot();
    const windows = await inspect({ clip: "step", sample_count: 9 });
    assert.deepEqual(windows, {
      ok: true,
      revision: 0,
      clip: "step",
      duration_s: 2,
      sample_count: 9,
      max_slide_units: 0,
      total_windows: 2,
      windows: [
        {
          source: "explicit",
          constraint: "hand_lock",
          node: "hand",
          points: ["palm"],
          enabled: true,
          start_s: 0.25,
          end_s: 1,
        },
        {
          source: "inferred",
          point: "toe",
          node: "foot",
          kind: "contact",
          start_s: 0,
          end_s: 0.5,
          samples: 3,
        },
      ],
      unsupported: [{ point: "sway", node: "wrist", reason: "no_evidence" }],
      total_unsupported: 1,
      truncated: false,
    });
    // The read repeats identically and touches neither the revision nor the
    // annotations or authored contact points.
    assert.deepEqual(await inspect({ clip: "step", sample_count: 9 }), windows);
    assert.deepEqual(await snapshot(), before);
  });

  test("honours the shared limit and a caller tolerance", async () => {
    const bounded = await inspect({ clip: "step", sample_count: 9, limit: 1 });
    assert.equal(bounded.windows.length, 1);
    assert.equal(bounded.total_windows, 2);
    assert.equal(bounded.total_unsupported, 1);
    assert.equal(bounded.truncated, true);

    const tolerant = await inspect({
      clip: "step",
      sample_count: 9,
      max_slide_units: 0.01,
    });
    assert.equal(tolerant.max_slide_units, 0.01);
    assert.equal(tolerant.total_windows, 2);
  });

  test("rejects unknown clips, closed members and out-of-range values", async () => {
    assert.equal(
      failureOf(await tools.call("animator_inspect", { mode: "contact_windows", clip: "missing" }))
        .error.code,
      "unknown_id",
    );
    for (const args of [
      { mode: "contact_windows", clip: "step", sample_count: 2 },
      { mode: "contact_windows", clip: "step", sample_count: 4097 },
      { mode: "contact_windows", clip: "step", limit: 0 },
      { mode: "contact_windows", clip: "step", limit: 257 },
      { mode: "contact_windows", clip: "step", max_slide_units: -1 },
      { mode: "contact_windows", clip: "step", time_s: 0 },
      { mode: "contact_windows" },
    ]) {
      const failure = failureOf(await tools.call("animator_inspect", args));
      assert.equal(failure.revision, 0);
      assert.match(failure.error.code, /^(invalid_argument|parse_error)$/);
    }
    assert.equal((await snapshot()).revision, 0);
  });
});
