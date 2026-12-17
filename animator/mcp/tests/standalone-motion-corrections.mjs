// Focused standalone MCP checks for atomic motion-correction commands.
//
// Coverage:
//
//   1. one batch filters jitter, simplifies and repairs a loop seam through the
//      shared runtime, reports measured before/after metrics and changes sampled
//      motion;
//   2. one undo restores the whole document and one redo replays the batch;
//   3. an invalid late correction rolls the whole batch back without history or
//      revision changes, and a stale revision is refused without writing.
//
// Run with: node --test animator/mcp/tests/standalone-motion-corrections.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { createStandalone } from "../standalone.mjs";

const DOCUMENT = {
  schema_version: 1,
  name: "motion_corrections_mcp",
  units: { pixels_per_unit: 1.0 },
  skeleton: {
    nodes: [
      {
        id: "root",
        name: "Root",
        parent: null,
        rest: {
          translation: { x: 0.0, y: 0.0 },
          rotation_rad: 0.0,
          scale: { x: 1.0, y: 1.0 },
        },
        local: {
          translation: { x: 0.0, y: 0.0 },
          rotation_rad: 0.0,
          scale: { x: 1.0, y: 1.0 },
        },
        length: null,
      },
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  default_skin: "default",
  layers: [
    { id: "base", name: "Base", visible: true, locked: false, mask: null },
  ],
  clips: [
    {
      id: "noisy",
      name: "Noisy",
      duration_s: 1.0,
      looping: true,
      transform_tracks: [
        {
          node: "root",
          translation: [
            { time_s: 0.0, value: { x: 0.0, y: 0.0 } },
            { time_s: 0.2, value: { x: 1.0, y: 0.0 } },
            { time_s: 0.4, value: { x: -1.0, y: 0.0 } },
            { time_s: 0.6, value: { x: 1.0, y: 0.0 } },
            { time_s: 0.8, value: { x: -1.0, y: 0.0 } },
            { time_s: 1.0, value: { x: 1.0, y: 0.0 } },
          ],
        },
      ],
    },
    {
      id: "linear",
      name: "Linear",
      duration_s: 1.0,
      looping: false,
      transform_tracks: [
        {
          node: "root",
          translation: [
            { time_s: 0.0, value: { x: 0.0, y: 0.0 } },
            { time_s: 0.5, value: { x: 5.0, y: 0.0 } },
            { time_s: 1.0, value: { x: 10.0, y: 0.0 } },
          ],
        },
      ],
    },
  ],
};

const CORRECTIONS = [
  { type: "filter_clip_motion", clip: "noisy" },
  { type: "simplify_clip_motion", clip: "linear", tolerance: 1e-4 },
  { type: "repair_clip_loop_seam", clip: "noisy" },
];

const bodyOf = (result) => JSON.parse(result.content[0].text);
const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return bodyOf(result);
};

describe("standalone motion corrections", () => {
  let tools;

  before(async () => {
    tools = await createStandalone();
  });

  after(async () => {
    await tools.close();
  });

  beforeEach(async () => {
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(DOCUMENT) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));

  const translationAt = async (clip, time_s) => {
    const sampled = envelopeOf(
      await tools.call("animator_sample", {
        clip,
        skin: "default",
        time_s,
      }),
    );
    return sampled.sample.nodes.find((node) => node.id === "root").local.translation;
  };

  test("one correction batch changes motion, reports metrics and is one undo", async () => {
    const before = await snapshot();
    const beforeMid = await translationAt("noisy", 0.4);
    const beforeSeam = await translationAt("noisy", 0.0);

    const applied = envelopeOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        commands: CORRECTIONS,
      }),
    );
    assert.equal(applied.ok, true);
    assert.equal(applied.revision, 1);
    assert.equal(applied.metrics.length, 3);
    assert.equal(applied.metrics[0].type, "filter_clip_motion");
    assert.ok(applied.metrics[0].filtered_keys > 0);
    assert.deepEqual(applied.metrics[1], {
      type: "simplify_clip_motion",
      keys_before: 3,
      keys_after: 2,
      removed_keys: 1,
      max_error: 0,
    });
    assert.equal(applied.metrics[2].type, "repair_clip_loop_seam");
    assert.ok(applied.metrics[2].repaired_keys > 0);

    const after = await snapshot();
    const linear = after.document.clips.find((clip) => clip.id === "linear");
    assert.equal(linear.transform_tracks[0].translation.length, 2);
    assert.notDeepEqual(await translationAt("noisy", 0.4), beforeMid);
    assert.notDeepEqual(await translationAt("noisy", 0.0), beforeSeam);

    const undone = envelopeOf(
      await tools.call("animator_undo", { base_revision: 1 }),
    );
    assert.deepEqual(undone, { ok: true, revision: 2 });
    const restored = await snapshot();
    assert.equal(restored.revision, 2);
    assert.deepEqual(restored.document, before.document);

    const redone = envelopeOf(
      await tools.call("animator_redo", { base_revision: 2 }),
    );
    assert.deepEqual(redone, { ok: true, revision: 3 });
    const replayed = await snapshot();
    assert.equal(replayed.revision, 3);
    assert.deepEqual(replayed.document, after.document);
  });

  test("an invalid late correction rolls back without touching history", async () => {
    const before = await snapshot();
    const failed = bodyOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        commands: [
          { type: "filter_clip_motion", clip: "noisy" },
          { type: "simplify_clip_motion", clip: "linear", samples_per_span: 0 },
        ],
      }),
    );
    assert.equal(failed.ok, false);
    assert.equal(failed.revision, 0);
    assert.equal(failed.error.code, "invalid_argument");
    assert.match(failed.error.message, /samples_per_span/);
    assert.deepEqual(await snapshot(), before);

    const undo = bodyOf(await tools.call("animator_undo", { base_revision: 0 }));
    assert.equal(undo.ok, false);
    assert.equal(undo.error.code, "invalid_argument");
    assert.equal(undo.revision, 0);

    const badStrength = bodyOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: { type: "filter_clip_motion", clip: "noisy", strength: 1.5 },
      }),
    );
    assert.equal(badStrength.ok, false);
    assert.equal(badStrength.error.code, "invalid_argument");
    assert.equal(badStrength.revision, 0);

    const unknownClip = bodyOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: { type: "repair_clip_loop_seam", clip: "missing" },
      }),
    );
    assert.equal(unknownClip.ok, false);
    assert.equal(unknownClip.error.code, "unknown_id");
    assert.equal(unknownClip.revision, 0);
    assert.deepEqual(await snapshot(), before);
  });

  test("a stale revision refuses a correction without writing", async () => {
    const applied = envelopeOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: { type: "simplify_clip_motion", clip: "linear" },
      }),
    );
    assert.equal(applied.revision, 1);
    const before = await snapshot();

    const stale = bodyOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: { type: "repair_clip_loop_seam", clip: "noisy" },
      }),
    );
    assert.equal(stale.ok, false);
    assert.equal(stale.revision, 1);
    assert.equal(stale.error.code, "stale_revision");
    assert.equal(stale.error.expected, 0);
    assert.equal(stale.error.actual, 1);
    assert.deepEqual(await snapshot(), before);
  });
});
