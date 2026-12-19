// Intent-based timing and motion edits over the committed WebAssembly package.
//
// The card asks for pinning, mirroring, retiming, smoothing, key reduction,
// anticipation and follow-through to be composed from operations that already
// exist, with no duplicate MCP tool. This suite drives the same
// `animator_apply` commands, `animator_generate` kinds, `animator_patch` pose
// swap and `animator_analyze` report a client reaches over MCP:
//
//   1. smoothing and key reduction keep anchors, report measured key changes
//      and lower the aggregated smoothness findings;
//   2. retiming moves existing keys without touching neighbouring motion;
//   3. pinning holds an authored contact point inside a bounded drift;
//   4. mirroring swaps one symmetric node pair as one atomic patch;
//   5. anticipation and follow-through generate editable clips from the runtime;
//   6. a composed preview writes nothing, a protected key refuses the whole
//      batch and one undo restores the exact pre-batch document;
//   7. a locked key or contact window refuses the edit and one undo restores
//      the exact document.
//
// Run with: node --test animator/mcp/tests/standalone-motion-intents.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const transform = (translation, rotation_rad = 0) => ({
  translation,
  rotation_rad,
  scale: { x: 1.0, y: 1.0 },
});

const node = (id, parent, local, length = null) => ({
  id,
  name: id,
  parent,
  rest: local,
  local,
  length,
});

const translationKeys = (count, value) =>
  Array.from({ length: count }, (_, index) => {
    const time_s = index / (count - 1);
    return { time_s, value: value(time_s, index) };
  });

const DOCUMENT = {
  schema_version: 1,
  name: "motion_intents_mcp",
  units: { pixels_per_unit: 1.0 },
  skeleton: {
    nodes: [
      node("root", null, transform({ x: 0.0, y: 0.0 }), 1.0),
      node("foot", "root", transform({ x: 0.0, y: 0.0 }), 1.0),
      node("arm.L", "root", transform({ x: -2.0, y: 1.0 }, 0.2), 1.0),
      node("arm.R", "root", transform({ x: 2.0, y: 1.0 }, -0.2), 1.0),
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
      looping: false,
      transform_tracks: [
        {
          node: "root",
          translation: translationKeys(11, (time_s, index) => ({
            x: time_s,
            y: index % 2 === 1 ? 0.4 : -0.4,
          })),
        },
      ],
    },
    {
      id: "redundant",
      name: "Redundant",
      duration_s: 1.0,
      looping: false,
      transform_tracks: [
        {
          node: "root",
          translation: translationKeys(11, (time_s) => ({ x: time_s, y: 0.0 })),
        },
      ],
    },
    {
      id: "retime",
      name: "Retime",
      duration_s: 2.0,
      looping: false,
      transform_tracks: [
        {
          node: "root",
          translation: [
            { time_s: 0.0, value: { x: 0.0, y: 0.0 } },
            { time_s: 0.5, value: { x: 5.0, y: 0.0 } },
            { time_s: 1.0, value: { x: 10.0, y: 0.0 } },
            { time_s: 2.0, value: { x: 10.0, y: 0.0 } },
          ],
        },
      ],
    },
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
const smoothnessFindings = (report) =>
  report.findings.filter((finding) => finding.check === "smoothness");
const maxSmoothness = (report) =>
  Math.max(0, ...smoothnessFindings(report).map((finding) => finding.value));

describe("standalone intent-based motion edits", () => {
  let tools;

  before(async () => {
    tools = composeTargets(await createStandalone());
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
  const apply = async (baseRevision, payload) =>
    bodyOf(await tools.call("animator_apply", { base_revision: baseRevision, ...payload }));
  const sampleLocal = async (clip, time_s, nodeId) => {
    const sampled = envelopeOf(
      await tools.call("animator_sample", { clip, skin: "default", time_s }),
    );
    return sampled.sample.nodes.find((entry) => entry.id === nodeId).local;
  };
  const report = async (clip, thresholds) => {
    const body = envelopeOf(
      await tools.call("animator_analyze", {
        clip,
        skin: "default",
        pose: null,
        sample_count: 65,
        thresholds,
        mode: "report",
      }),
    );
    return body.report;
  };

  test("smoothing and key reduction compose, measure and undo as one revision", async () => {
    const before = await snapshot();
    const beforeReport = await report("noisy", {
      jerk_units_per_s3: 1.0,
      speed_units_per_s: 100.0,
    });
    assert.ok(
      smoothnessFindings(beforeReport).length > 0,
      "the noisy clip must report a smoothness finding before filtering",
    );
    const beforeSmoothness = maxSmoothness(beforeReport);
    const anchor = await sampleLocal("noisy", 0.5, "root");

    const edits = [
      {
        type: "filter_clip_motion",
        clip: "noisy",
        anchor_times: [0.5],
      },
      { type: "simplify_clip_motion", clip: "redundant", tolerance: 1e-6 },
    ];
    const preview = await apply(0, { commands: edits, preview: true });
    assert.equal(preview.ok, true);
    assert.equal(preview.revision, 0);
    assert.equal(preview.preview, true);
    assert.ok(preview.change_count > 0);
    assert.deepEqual(await snapshot(), before, "preview must write nothing");

    const applied = envelopeOf(
      await tools.call("animator_apply", { base_revision: 0, commands: edits }),
    );
    assert.equal(applied.revision, 1);
    assert.equal(applied.metrics.length, 2);
    assert.equal(applied.metrics[0].type, "filter_clip_motion");
    assert.ok(applied.metrics[0].filtered_keys > 0);
    const reduction = applied.metrics[1];
    assert.equal(reduction.type, "simplify_clip_motion");
    assert.equal(reduction.keys_before, 11);
    assert.ok(reduction.keys_after < reduction.keys_before);
    assert.ok(reduction.max_error <= 1e-6, `bounded deviation ${reduction.max_error}`);

    const afterReport = await report("noisy", {
      jerk_units_per_s3: 1.0,
      speed_units_per_s: 100.0,
    });
    const afterSmoothness = maxSmoothness(afterReport);
    assert.ok(
      afterSmoothness < beforeSmoothness,
      `measured smoothness peak ${beforeSmoothness} -> ${afterSmoothness}`,
    );
    const anchored = await sampleLocal("noisy", 0.5, "root");
    assert.deepEqual(anchored, anchor, "the anchored key must stay bit-exact");

    const after = await snapshot();
    const redundant = after.document.clips.find((clip) => clip.id === "redundant");
    assert.equal(redundant.transform_tracks[0].translation.length, reduction.keys_after);

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 1 }));
    assert.deepEqual(undone, { ok: true, revision: 2 });
    const restored = await snapshot();
    assert.deepEqual(restored.document, before.document, "one undo restores the exact document");
  });

  test("retiming moves authored keys and leaves outside motion unchanged", async () => {
    const before = await snapshot();
    const beforeHalf = await sampleLocal("retime", 0.5, "root");
    const beforeOne = await sampleLocal("retime", 1.0, "root");
    const outside = await sampleLocal("retime", 1.5, "root");
    const end = await sampleLocal("retime", 2.0, "root");

    const retime = [
      {
        type: "move_keyframe",
        clip: "retime",
        node: "root",
        channel: "translation",
        from_time_s: 0.5,
        to_time_s: 0.7,
      },
      {
        type: "move_keyframe",
        clip: "retime",
        node: "root",
        channel: "translation",
        from_time_s: 1.0,
        to_time_s: 1.4,
      },
    ];
    const applied = await apply(0, { commands: retime });
    assert.deepEqual(applied, { ok: true, revision: 1 });

    assert.deepEqual(await sampleLocal("retime", 0.7, "root"), beforeHalf);
    assert.deepEqual(await sampleLocal("retime", 1.4, "root"), beforeOne);
    assert.deepEqual(await sampleLocal("retime", 2.0, "root"), end);

    const after = await snapshot();
    const track = after.document.clips.find((clip) => clip.id === "retime")
      .transform_tracks[0].translation;
    assert.deepEqual(
      track.map((key) => key.time_s),
      [0.0, 0.7, 1.4, 2.0],
    );
    // Motion after the last edited key keeps its authored sample.
    assert.deepEqual(await sampleLocal("retime", 1.5, "root"), outside);

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 1 }));
    assert.deepEqual(undone, { ok: true, revision: 2 });
    assert.deepEqual((await snapshot()).document, before.document);
  });

  test("a locked key refuses a retime and an unlocked batch commits atomically", async () => {
    const locked = await apply(0, {
      command: {
        type: "set_locked_keys",
        keys: [
          {
            clip: "retime",
            node: "root",
            channel: "translation",
            time_s: 1.0,
          },
        ],
      },
    });
    assert.deepEqual(locked, { ok: true, revision: 1 });
    const before = await snapshot();

    const refused = failureOf(
      await tools.call("animator_apply", {
        base_revision: 1,
        commands: [
          { type: "simplify_clip_motion", clip: "redundant", tolerance: 1e-6 },
          {
            type: "move_keyframe",
            clip: "retime",
            node: "root",
            channel: "translation",
            from_time_s: 1.0,
            to_time_s: 1.4,
          },
        ],
      }),
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, 1);
    assert.match(refused.error.message, /locked/);
    assert.deepEqual(await snapshot(), before, "a refused batch writes nothing");

    const unlocked = await apply(1, {
      commands: [
        { type: "set_locked_keys", keys: [] },
        {
          type: "move_keyframe",
          clip: "retime",
          node: "root",
          channel: "translation",
          from_time_s: 1.0,
          to_time_s: 1.4,
        },
        {
          type: "set_locked_keys",
          keys: [
            {
              clip: "retime",
              node: "root",
              channel: "translation",
              time_s: 1.4,
            },
          ],
        },
      ],
    });
    assert.deepEqual(unlocked, { ok: true, revision: 2 });
    const after = await snapshot();
    assert.deepEqual(
      after.document.clips
        .find((clip) => clip.id === "retime")
        .transform_tracks[0].translation.map((key) => key.time_s),
      [0.0, 0.5, 1.4, 2.0],
    );
  });

  test("a composed preview writes nothing and one undo restores the whole batch", async () => {
    const locked = await apply(0, {
      command: {
        type: "set_locked_keys",
        keys: [
          {
            clip: "retime",
            node: "root",
            channel: "translation",
            time_s: 1.0,
          },
        ],
      },
    });
    assert.deepEqual(locked, { ok: true, revision: 1 });
    const prepared = await snapshot();
    const anchor = await sampleLocal("noisy", 0.5, "root");

    const composed = [
      { type: "filter_clip_motion", clip: "noisy", anchor_times: [0.5] },
      { type: "simplify_clip_motion", clip: "redundant", tolerance: 1e-6 },
      {
        type: "move_keyframe",
        clip: "retime",
        node: "root",
        channel: "translation",
        from_time_s: 0.5,
        to_time_s: 0.7,
      },
    ];
    const preview = await apply(1, { commands: composed, preview: true });
    assert.equal(preview.ok, true);
    assert.equal(preview.revision, 1);
    assert.equal(preview.preview, true);
    assert.ok(preview.change_count > 0);
    assert.deepEqual(await snapshot(), prepared, "a composed preview must write nothing");

    const protectedStep = {
      type: "move_keyframe",
      clip: "retime",
      node: "root",
      channel: "translation",
      from_time_s: 1.0,
      to_time_s: 1.4,
    };
    const refused = failureOf(
      await tools.call("animator_apply", {
        base_revision: 1,
        commands: [...composed, protectedStep],
      }),
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, 1);
    assert.match(refused.error.message, /locked/);
    assert.deepEqual(await snapshot(), prepared, "a refused composed batch writes nothing");

    const committed = envelopeOf(
      await tools.call("animator_apply", { base_revision: 1, commands: composed }),
    );
    assert.equal(committed.revision, 2);
    assert.deepEqual(
      committed.metrics.map((metric) => metric.type),
      ["filter_clip_motion", "simplify_clip_motion"],
    );
    const reduction = committed.metrics.find((metric) => metric.type === "simplify_clip_motion");
    assert.ok(reduction.max_error <= 1e-6, `bounded deviation ${reduction.max_error}`);
    assert.deepEqual(
      await sampleLocal("noisy", 0.5, "root"),
      anchor,
      "the anchored key must stay bit-exact",
    );
    const after = await snapshot();
    assert.deepEqual(
      after.document.clips
        .find((clip) => clip.id === "retime")
        .transform_tracks[0].translation.map((key) => key.time_s),
      [0.0, 0.7, 1.0, 2.0],
      "the protected key keeps its authored time",
    );

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 2 }));
    assert.deepEqual(undone, { ok: true, revision: 3 });
    assert.deepEqual(
      (await snapshot()).document,
      prepared.document,
      "one undo restores the exact pre-batch document",
    );
  });

  test("pinning holds a contact point inside a bounded drift", async () => {
    const authored = await apply(0, {
      command: {
        type: "set_contact_point",
        id: "heel.plant",
        name: "Heel",
        node: "foot",
        kind: "support",
        local: { x: 1.5, y: -0.25 },
      },
    });
    assert.deepEqual(authored, { ok: true, revision: 1 });
    const before = await snapshot();
    const pointAt = async (time_s) => {
      const inspected = envelopeOf(
        await tools.call("animator_inspect", {
          mode: "contact_points",
          clip: "plant",
          time_s,
        }),
      );
      return inspected.points.find((point) => point.id === "heel.plant").world;
    };
    const start = await pointAt(0.2);
    const end = await pointAt(0.8);
    const drift = Math.hypot(end.x - start.x, end.y - start.y);
    assert.ok(drift > 1.0, `the careless point must slide, got ${drift}`);

    const correction = {
      type: "correct_contact_drift",
      clip: "plant",
      skin: "default",
      point: "heel.plant",
      start_s: 0.2,
      end_s: 0.8,
    };
    const applied = envelopeOf(
      await tools.call("animator_apply", { base_revision: 1, command: correction }),
    );
    assert.equal(applied.revision, 2);
    const corrected = await snapshot();
    const metric = applied.metrics[0];
    close(metric.before_drift_units, drift, 1e-9, "reported before drift");
    assert.ok(metric.keys_written > 2);
    assert.ok(metric.after_drift_units < 1e-6, `bounded drift ${metric.after_drift_units}`);
    for (const time_s of [0.2, 0.5, 0.8]) {
      const world = await pointAt(time_s);
      close(world.x, start.x, 1e-6, `held x at ${time_s}`);
      close(world.y, start.y, 1e-6, `held y at ${time_s}`);
    }

    const rangeLock = await apply(2, {
      command: {
        type: "set_locked_time_ranges",
        ranges: [{ clip: "plant", start_s: 0.2, end_s: 0.8 }],
      },
    });
    assert.deepEqual(rangeLock, { ok: true, revision: 3 });
    const lockedSnapshot = await snapshot();
    const refused = failureOf(
      await tools.call("animator_apply", {
        base_revision: 3,
        command: { ...correction, start_s: 0.1, end_s: 0.9 },
      }),
    );
    assert.equal(refused.ok, false);
    assert.match(refused.error.message, /locked/);
    assert.deepEqual(await snapshot(), lockedSnapshot, "a locked contact window writes nothing");

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 3 }));
    assert.deepEqual(undone, { ok: true, revision: 4 });
    assert.deepEqual((await snapshot()).document, corrected.document);
  });

  test("mirroring swaps one symmetric pair as one atomic pose patch", async () => {
    const paired = await apply(0, {
      command: {
        type: "set_symmetric_pair",
        left: { kind: "node", node: "arm.L" },
        right: { kind: "node", node: "arm.R" },
      },
    });
    assert.deepEqual(paired, { ok: true, revision: 1 });
    const before = await snapshot();
    const left = before.document.skeleton.nodes.find((entry) => entry.id === "arm.L").local;
    const right = before.document.skeleton.nodes.find((entry) => entry.id === "arm.R").local;

    const patched = envelopeOf(
      await tools.call("animator_patch", {
        base_revision: 1,
        operations: [
          { op: "update", kind: "node", id: "arm.L", fields: { local: right } },
          { op: "update", kind: "node", id: "arm.R", fields: { local: left } },
        ],
      }),
    );
    assert.equal(patched.ok, true);
    assert.equal(patched.revision, 2);

    const after = await snapshot();
    assert.deepEqual(
      after.document.skeleton.nodes.find((entry) => entry.id === "arm.L").local,
      right,
    );
    assert.deepEqual(
      after.document.skeleton.nodes.find((entry) => entry.id === "arm.R").local,
      left,
    );
    const leftWorld = await sampleLocal("noisy", 0.0, "arm.L");
    const rightWorld = await sampleLocal("noisy", 0.0, "arm.R");
    assert.notDeepEqual(leftWorld, rightWorld, "the pair still carries distinct locals");

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 2 }));
    assert.deepEqual(undone, { ok: true, revision: 3 });
    assert.deepEqual((await snapshot()).document, before.document);
  });

  test("anticipation and follow-through generate editable clips and reject bad requests", async () => {
    const easing = { control1: { x: 0.37, y: 0.0 }, control2: { x: 0.63, y: 1.0 } };
    const base = await sampleLocal("noisy", 0.0, "arm.L");

    const anticipation = bodyOf(
      await tools.call("animator_generate", {
        base_revision: 0,
        kind: "anticipation",
        request: {
          clip: "anticipation",
          node: "arm.L",
          duration_s: 0.8,
          translation_units: { x: -1.5, y: 0.75 },
          rotation_rad: -0.3,
          easing,
        },
      }),
    );
    assert.equal(anticipation.ok, true);
    assert.equal(anticipation.revision, 1);
    assert.equal(anticipation.looping, false);
    assert.equal(anticipation.track_count, 1);
    assert.ok(anticipation.key_count >= 4);
    const anticipationEnd = await sampleLocal("anticipation", 0.8, "arm.L");
    close(anticipationEnd.translation.x, base.translation.x - 1.5, 1e-9, "anticipation x");
    close(anticipationEnd.translation.y, base.translation.y + 0.75, 1e-9, "anticipation y");
    close(anticipationEnd.rotation_rad, base.rotation_rad - 0.3, 1e-9, "anticipation rotation");

    const follow = bodyOf(
      await tools.call("animator_generate", {
        base_revision: 1,
        kind: "follow_through",
        request: {
          clip: "follow_through",
          node: "arm.R",
          duration_s: 2.0,
          lead_stop_s: 0.5,
          translation_units: { x: -1.5, y: 0.75 },
          rotation_rad: -0.3,
          oscillations: 2,
          damping: 0.5,
          easing,
        },
      }),
    );
    assert.equal(follow.ok, true);
    assert.equal(follow.revision, 2);
    const baseRight = DOCUMENT.skeleton.nodes.find((entry) => entry.id === "arm.R").local;
    const hold = await sampleLocal("follow_through", 0.4, "arm.R");
    const trail = await sampleLocal("follow_through", 0.8, "arm.R");
    const settle = await sampleLocal("follow_through", 2.0, "arm.R");
    close(hold.translation.x, baseRight.translation.x, 1e-9, "hold before lead stop");
    close(hold.translation.y, baseRight.translation.y, 1e-9, "hold before lead stop y");
    assert.notDeepEqual(trail.translation, baseRight.translation, "trailing motion must move");
    close(settle.translation.x, baseRight.translation.x, 1e-9, "settles at the baseline x");
    close(settle.translation.y, baseRight.translation.y, 1e-9, "settles at the baseline y");
    close(settle.rotation_rad, baseRight.rotation_rad, 1e-9, "settles at the baseline rotation");

    const badNode = failureOf(
      await tools.call("animator_generate", {
        base_revision: 2,
        kind: "anticipation",
        request: {
          clip: "bad_anticipation",
          node: "missing",
          duration_s: 0.8,
          translation_units: { x: 1.0, y: 0.0 },
          rotation_rad: 0.0,
          easing,
        },
      }),
    );
    assert.equal(badNode.ok, false);
    assert.equal(badNode.error.code, "procedural_error");
    const badDamping = failureOf(
      await tools.call("animator_generate", {
        base_revision: 2,
        kind: "follow_through",
        request: {
          clip: "bad_follow",
          node: "arm.R",
          duration_s: 2.0,
          lead_stop_s: 0.5,
          translation_units: { x: 1.0, y: 0.0 },
          rotation_rad: 0.0,
          oscillations: 2,
          damping: 1.0,
          easing,
        },
      }),
    );
    assert.equal(badDamping.ok, false);
    assert.equal(badDamping.error.code, "procedural_error");
    const stale = failureOf(
      await tools.call("animator_generate", {
        base_revision: 0,
        kind: "anticipation",
        request: {
          clip: "stale_anticipation",
          node: "arm.L",
          duration_s: 0.8,
          translation_units: { x: 1.0, y: 0.0 },
          rotation_rad: 0.0,
          easing,
        },
      }),
    );
    assert.equal(stale.error.code, "stale_revision");

    const undoFollow = envelopeOf(await tools.call("animator_undo", { base_revision: 2 }));
    assert.deepEqual(undoFollow, { ok: true, revision: 3 });
    const undoAnticipation = envelopeOf(
      await tools.call("animator_undo", { base_revision: 3 }),
    );
    assert.deepEqual(undoAnticipation, { ok: true, revision: 4 });
    const restored = await snapshot();
    assert.equal(restored.document.clips.length, DOCUMENT.clips.length);
  });
});
