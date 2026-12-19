// Focused standalone MCP checks for persistent contact-drift clip correction.
//
// Coverage:
//
//   1. a named support point with a local offset is held over a selected
//      interval by writing persistent translation keys, with before/after drift
//      measured through the apply metrics and contact point queries;
//   2. motion outside the closed interval and the authored root keys stay
//      unchanged, while the corrected document still samples the held point
//      through ordinary tools;
//   3. one undo restores the pre-correction document and one redo replays it;
//   4. invalid point/node/window/target requests and a stale revision fail
//      without writing, and a late invalid correction rolls a batch back.
//
// Run with: node --test animator/mcp/tests/standalone-contact-drift.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { createStandalone } from "../standalone.mjs";

const DOCUMENT = {
  schema_version: 1,
  name: "contact_drift_mcp",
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
      {
        id: "foot",
        name: "Foot",
        parent: "root",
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
        length: 1.0,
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
      id: "plant",
      name: "Plant",
      duration_s: 1.0,
      looping: false,
      transform_tracks: [
        {
          node: "root",
          translation: [
            { time_s: 0.0, value: { x: 0.0, y: 0.0 } },
            { time_s: 0.5, value: { x: 2.0, y: 0.0 } },
            { time_s: 1.0, value: { x: 4.0, y: 0.0 } },
          ],
        },
        {
          node: "foot",
          rotation: [
            { time_s: 0.0, value: 0.0 },
            { time_s: 1.0, value: 0.5 },
          ],
        },
      ],
    },
  ],
};

const bodyOf = (result) => JSON.parse(result.content[0].text);
const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return bodyOf(result);
};
const failureOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return bodyOf(result);
};
const close = (actual, expected, tolerance, label) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} +/- ${tolerance}, got ${actual}`,
  );
};

describe("standalone persistent contact drift correction", () => {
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

  const apply = async (baseRevision, command) =>
    bodyOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const pointAt = async (time_s) => {
    const result = envelopeOf(
      await tools.call("animator_inspect", {
        mode: "contact_points",
        clip: "plant",
        time_s,
      }),
    );
    return result.points.find((point) => point.id === "heel.plant").world;
  };

  const correction = {
    type: "correct_contact_drift",
    clip: "plant",
    skin: "default",
    point: "heel.plant",
    start_s: 0.2,
    end_s: 0.8,
  };

  async function authorPoint() {
    const authored = await apply(0, {
      type: "set_contact_point",
      id: "heel.plant",
      name: "Heel",
      node: "foot",
      kind: "support",
      local: { x: 1.5, y: -0.25 },
    });
    assert.deepEqual(authored, { ok: true, revision: 1 });
  }

  test("holds the named local point, reports drift and preserves outside motion", async () => {
    await authorPoint();
    const before = await snapshot();
    const beforeStart = await pointAt(0.2);
    const beforeEnd = await pointAt(0.8);
    const beforeOutside = await pointAt(0.05);
    const beforeAfterOutside = await pointAt(0.95);
    const beforeDrift = Math.hypot(
      beforeEnd.x - beforeStart.x,
      beforeEnd.y - beforeStart.y,
    );
    assert.ok(beforeDrift > 2.0, "the uncorrected point must drift");

    const applied = envelopeOf(
      await tools.call("animator_apply", { base_revision: 1, command: correction }),
    );
    assert.equal(applied.ok, true);
    assert.equal(applied.revision, 2);
    assert.equal(applied.metrics.length, 1);
    const metric = applied.metrics[0];
    assert.equal(metric.type, "correct_contact_drift");
    assert.equal(metric.point, "heel.plant");
    assert.equal(metric.node, "foot");
    close(metric.before_drift_units, beforeDrift, 1e-9, "reported before drift");
    assert.ok(metric.keys_written > 2);
    assert.ok(metric.after_drift_units < 1e-6, `after drift ${metric.after_drift_units}`);

    const after = await snapshot();
    assert.equal(after.revision, 2);
    const footTrack = after.document.clips[0].transform_tracks.find(
      (track) => track.node === "foot",
    );
    assert.ok(footTrack.translation.length > 2, "correction must persist keys");
    // The point local offset and kind are untouched; the root keys are intact.
    const point = after.document.contact_points.find((entry) => entry.id === "heel.plant");
    assert.deepEqual(point.local, { x: 1.5, y: -0.25 });
    assert.equal(point.kind, "support");
    assert.deepEqual(
      after.document.clips[0].transform_tracks.find((track) => track.node === "root")
        .translation,
      before.document.clips[0].transform_tracks.find((track) => track.node === "root")
        .translation,
    );

    for (const time_s of [0.2, 0.5, 0.8]) {
      const world = await pointAt(time_s);
      close(world.x, beforeStart.x, 1e-6, `held x at ${time_s}`);
      close(world.y, beforeStart.y, 1e-6, `held y at ${time_s}`);
    }
    // Local offsets on the rotating foot make the held node origin move away
    // from the held point; the point still stays planted.
    const outsideBefore = await pointAt(0.05);
    const outsideAfter = await pointAt(0.95);
    close(outsideBefore.x, beforeOutside.x, 1e-9, "outside before x");
    close(outsideBefore.y, beforeOutside.y, 1e-9, "outside before y");
    close(outsideAfter.x, beforeAfterOutside.x, 1e-9, "outside after x");
    close(outsideAfter.y, beforeAfterOutside.y, 1e-9, "outside after y");

    const undone = envelopeOf(
      await tools.call("animator_undo", { base_revision: 2 }),
    );
    assert.deepEqual(undone, { ok: true, revision: 3 });
    const restored = await snapshot();
    assert.equal(restored.revision, 3);
    assert.deepEqual(restored.document, before.document);

    const redone = envelopeOf(await tools.call("animator_redo", { base_revision: 3 }));
    assert.deepEqual(redone, { ok: true, revision: 4 });
    const replayed = await snapshot();
    assert.equal(replayed.revision, 4);
    assert.deepEqual(replayed.document, after.document);
  });

  test("a moving target frame holds the relative point without moving the target", async () => {
    await authorPoint();
    const beforeStart = await pointAt(0.2);
    const beforeEnd = await pointAt(0.8);
    const applied = envelopeOf(
      await tools.call("animator_apply", {
        base_revision: 1,
        command: { ...correction, target: "root" },
      }),
    );
    assert.equal(applied.ok, true);
    assert.equal(applied.revision, 2);
    const metric = applied.metrics[0];
    assert.ok(metric.before_drift_units > 0.1);
    assert.ok(metric.after_drift_units < 1e-6, `targeted after drift ${metric.after_drift_units}`);

    // Target-relative hold: the foot point moves with the root's linear motion
    // and keeps the same offset in the target frame at both endpoints.
    const afterStart = await pointAt(0.2);
    const afterEnd = await pointAt(0.8);
    close(afterStart.x, beforeStart.x, 1e-6, "target start x");
    close(afterStart.y, beforeStart.y, 1e-6, "target start y");
    const rootEnd = envelopeOf(
      await tools.call("animator_sample", {
        clip: "plant",
        skin: "default",
        time_s: 0.8,
      }),
    );
    const rootNode = rootEnd.sample.nodes.find((node) => node.id === "root");
    close(rootNode.local.translation.x, 3.2, 1e-9, "root target untouched");
    // The start point in the root frame is the same at the end: subtract the
    // target's x advance (3.2 - 0.8 = 2.4) from both endpoints.
    const relativeStart = beforeStart.x - 0.8;
    close(afterEnd.x - rootNode.local.translation.x, relativeStart, 1e-5, "target end relative x");
    close(afterEnd.y - 0.0, beforeStart.y - 0.0, 1e-5, "target end relative y");
  });

  test("invalid requests, stale revisions and late batch failures write nothing", async () => {
    await authorPoint();
    const before = await snapshot();

    const cases = [
      [{ ...correction, point: "missing" }, "unknown_id"],
      [{ ...correction, clip: "missing" }, "unknown_id"],
      [{ ...correction, skin: "missing" }, "unknown_id"],
      [{ ...correction, point: undefined, node: "missing" }, "unknown_id"],
      [{ ...correction, target: "missing" }, "unknown_id"],
      [{ ...correction, type: "missing_type" }, "parse_error"],
      [{ ...correction, start_s: 0.8, end_s: 0.2 }, "invalid_argument"],
      [{ ...correction, start_s: 0.5, end_s: 0.5 }, "invalid_argument"],
      [{ ...correction, start_s: -0.1, end_s: 0.8 }, "invalid_argument"],
      [{ ...correction, start_s: 0.2, end_s: 1.5 }, "invalid_argument"],
      [{ ...correction, point: undefined }, "invalid_argument"],
      [{ ...correction, node: "foot" }, "invalid_argument"],
    ];
    for (const [command, code] of cases) {
      const result = await tools.call("animator_apply", {
        base_revision: 1,
        command: JSON.parse(JSON.stringify(command)),
      });
      const body = failureOf(result);
      assert.equal(body.ok, false, JSON.stringify(command));
      assert.equal(body.error.code, code, JSON.stringify(command));
    }

    const failedBatch = failureOf(
      await tools.call("animator_apply", {
        base_revision: 1,
        commands: [correction, { ...correction, point: "missing" }],
      }),
    );
    assert.equal(failedBatch.ok, false);
    assert.equal(failedBatch.error.code, "unknown_id");
    assert.equal(failedBatch.revision, 1);
    const afterFailed = await snapshot();
    assert.equal(afterFailed.revision, 1);
    assert.deepEqual(afterFailed.document, before.document);

    const applied = envelopeOf(
      await tools.call("animator_apply", { base_revision: 1, command: correction }),
    );
    assert.equal(applied.revision, 2);
    const beforeStale = await snapshot();
    const stale = failureOf(
      await tools.call("animator_apply", { base_revision: 1, command: correction }),
    );
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "stale_revision");
    assert.equal(stale.error.expected, 1);
    assert.equal(stale.error.actual, 2);
    assert.equal(stale.revision, 2);
    assert.deepEqual(await snapshot(), beforeStale);
  });

  // Regression: a second correction over the same window recomputes the bridge
  // key from the first one and used to write a duplicate time, so the committed
  // clip failed every later validation with InvalidKeys.
  test("repeated corrections keep the clip valid for later writes, save and undo", async () => {
    await authorPoint();
    const window = { ...correction, start_s: 0.1, end_s: 0.4 };
    const lockedKey = { clip: "plant", node: "foot", channel: "rotation", time_s: 1.0 };
    const locked = envelopeOf(
      await tools.call("animator_apply", {
        base_revision: 1,
        command: { type: "set_locked_keys", keys: [lockedKey] },
      }),
    );
    assert.equal(locked.revision, 2);

    const footTimes = async () => {
      const current = await snapshot();
      return current.document.clips[0].transform_tracks
        .find((track) => track.node === "foot")
        .translation.map((key) => key.time_s);
    };
    const assertIncreasing = (times) => {
      for (let index = 1; index < times.length; index += 1) {
        assert.ok(
          times[index] > times[index - 1],
          `key times must stay strictly increasing: ${times[index]} after ${times[index - 1]}`,
        );
      }
    };

    const first = envelopeOf(
      await tools.call("animator_apply", { base_revision: 2, command: window }),
    );
    assert.equal(first.revision, 3);
    assertIncreasing(await footTimes());

    const second = envelopeOf(
      await tools.call("animator_apply", { base_revision: 3, command: window }),
    );
    assert.equal(second.revision, 4);
    const corrected = await footTimes();
    assertIncreasing(corrected);
    assert.ok(corrected.length > 2);

    // The lock list survived both corrections: its key still refuses an edit.
    const lockedWrite = failureOf(
      await tools.call("animator_apply", {
        base_revision: 4,
        command: {
          type: "set_keyframe",
          clip: "plant",
          node: "foot",
          channel: "rotation",
          time_s: 1.0,
          value: 0.25,
          interpolation: { mode: "linear" },
        },
      }),
    );
    assert.equal(lockedWrite.ok, false);
    assert.match(lockedWrite.error.message, /is locked/);

    const later = envelopeOf(
      await tools.call("animator_apply", {
        base_revision: 4,
        command: {
          type: "set_keyframe",
          clip: "plant",
          node: "foot",
          channel: "rotation",
          time_s: 0.95,
          value: 0.25,
          interpolation: { mode: "linear" },
        },
      }),
    );
    assert.equal(later.revision, 5);
    const written = await snapshot();

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 5 }));
    assert.equal(undone.revision, 6);
    assert.deepEqual(await footTimes(), corrected);
    const redone = envelopeOf(await tools.call("animator_redo", { base_revision: 6 }));
    assert.equal(redone.revision, 7);
    const replayed = await snapshot();
    assert.deepEqual(replayed.document, written.document);

    const saved = envelopeOf(await tools.call("animator_export", { format: "ron" }));
    const reopened = envelopeOf(
      await tools.call("animator_open", { content: saved.document }),
    );
    assert.equal(reopened.revision, 0);
    assert.deepEqual(
      (await snapshot()).document.clips[0].transform_tracks
        .find((track) => track.node === "foot")
        .translation.map((key) => key.time_s),
      corrected,
    );
    const edited = envelopeOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: {
          type: "set_keyframe",
          clip: "plant",
          node: "foot",
          channel: "rotation",
          time_s: 0.5,
          value: 0.125,
          interpolation: { mode: "linear" },
        },
      }),
    );
    assert.equal(edited.revision, 1);
  });
});
