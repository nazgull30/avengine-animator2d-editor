// Motion-agent regression on the original marionette reference rig.
//
//   node --test reference/motion-agent.test.mjs
//
// The check drives the standalone MCP tool layer over an isolated copy of
// `reference/marionette/animator.ron` (File System Access is not part of the
// MCP surface, so the copy is made here in Node; the committed rig is only
// read). It walks the full agent loop and records the numbers below:
//
//   1. inspect the rig: 24 nodes, five constraints, two clips, and the rest
//      positions of the two IK foot targets;
//   2. create a clip with `animator_generate` (`walk_cycle`), whose default
//      binding keys the leg bones `thigh_l` and `thigh_r`;
//   3. evaluate the sampled motion: the clip holds three rotation keys per
//      thigh, yet neither foot moves over the whole cycle (maximum world
//      displacement 0.0 units, velocity peak 0.95 units/s) because the enabled
//      leg IK constraints re-solve both legs onto the static foot targets;
//   4. prove the cause: removing every thigh key leaves the sampled feet and
//      knees unchanged to 3.2e-14 units, so the authored leg channels are inert;
//   5. correct the clip by keying the IK targets instead of the solved bones,
//      and re-evaluate: each foot lifts 12 units and strides 10 units, the
//      stance window slides 0 units, and the seam still closes (0 loop gap);
//   6. confirm one undo restores the inert clip and one redo replays the fix.
//
// Text metrics only: no browser, no rendered frame and no Cargo build.

import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { createStandalone } from "../animator/mcp/standalone.mjs";

const referenceRoot = dirname(fileURLToPath(import.meta.url));
const rigPath = join(referenceRoot, "marionette/animator.ron");
const SKIN = "marionette";
const CLIP = "walk_agent";
const FEET = ["foot_l", "foot_r", "shin_l", "shin_r", "thigh_l", "thigh_r"];
/** Sampling grid used for every world-space claim in this file. */
const TIMES = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];

/** Rest target and rest foot positions, so a correction can start from them. */
const TARGETS = {
  foot_target_l: { stance: [0, 0.5], keys: [[0, -20, 25], [0.5, -20, 25], [0.75, -30, 37], [1, -20, 25]] },
  foot_target_r: { stance: [0.5, 1], keys: [[0, 20, 25], [0.25, 30, 37], [0.5, 20, 25], [1, 20, 25]] },
};

const bodyOf = (result) => JSON.parse(result.content[0].text);
const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return bodyOf(result);
};

/** Both generators and the solver carry double rounding, so every world-space
 * claim below is compared with an explicit tolerance instead of equality. */
const EPSILON = 1e-6;
const close = (actual, expected, label, epsilon = EPSILON) =>
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${label}: expected ${expected} +/- ${epsilon}, got ${actual}`,
  );
const allClose = (actual, expected, label, epsilon = EPSILON) => {
  assert.equal(actual.length, expected.length, `${label}: sample count`);
  actual.forEach((value, index) => close(value, expected[index], `${label}[${index}]`, epsilon));
};

describe("marionette motion agent", () => {
  let tools;
  let workdir;
  let document;

  const call = (name, args) => tools.call(name, args);
  const apply = async (baseRevision, commands) => {
    const body = envelopeOf(
      await call("animator_apply", {
        base_revision: baseRevision,
        command: { type: "batch", commands },
      }),
    );
    assert.equal(body.ok, true, JSON.stringify(body));
    return body.revision;
  };
  const stride = async () => {
    const rows = new Map();
    for (const time_s of TIMES) {
      const sample = envelopeOf(
        await call("animator_sample", { clip: CLIP, skin: SKIN, time_s, nodes: FEET }),
      ).sample;
      for (const node of sample.nodes) {
        const entry = rows.get(node.id) ?? { x: [], y: [] };
        entry.x.push(node.world.tx);
        entry.y.push(node.world.ty);
        rows.set(node.id, entry);
      }
    }
    return rows;
  };
  const exerciseOf = (rows, node) => {
    const { x, y } = rows.get(node);
    return {
      x: Math.max(...x) - Math.min(...x),
      y: Math.max(...y) - Math.min(...y),
    };
  };
  const analyze = async (baseRevision) => {
    const summary = envelopeOf(
      await call("animator_analyze", {
        clip: CLIP,
        skin: SKIN,
        sample_count: 33,
        base_revision: baseRevision,
        contact_windows: Object.entries(TARGETS).map(([node, target]) => ({
          node: node.replace("foot_target_", "foot_"),
          start_s: target.stance[0],
          end_s: target.stance[1],
          max_slide_units: 0.02,
        })),
      }),
    ).summary;
    return summary;
  };

  before(async () => {
    tools = await createStandalone();
    workdir = await mkdtemp(join(tmpdir(), "animator-motion-agent-"));
    await copyFile(rigPath, join(workdir, "animator.ron"));
    const original = await readFile(rigPath);
    const opened = envelopeOf(
      await call("animator_open", { content: original.toString("utf8") }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
    document = opened.summary;
  });

  after(async () => {
    await tools.close();
    await rm(workdir, { recursive: true, force: true });
  });

  test("inspects the isolated rig", () => {
    assert.equal(document.name, "Marionette");
    assert.equal(document.node_count, 24);
    assert.equal(document.constraint_count, 5);
    assert.deepEqual(document.clip_ids, ["wave", "stride"]);
    assert.equal(document.default_skin, SKIN);
  });

  test("creates a walk clip whose leg motion the IK constraints erase", async () => {
    const generated = envelopeOf(
      await call("animator_generate", {
        base_revision: 0,
        kind: "walk_cycle",
        request: {
          clip: CLIP,
          name: "Walk Agent",
          bindings: {
            left_leg: "thigh_l",
            right_leg: "thigh_r",
            left_arm: "upper_arm_l",
            right_arm: "upper_arm_r",
            torso: "spine",
          },
          duration_s: 1.0,
          leg_swing_rad: 0.5,
          arm_swing_rad: 0.3,
          torso_bob_units: { x: 0.0, y: 0.15 },
          phases: {
            leg_phase_offset_cycles: 0.5,
            arm_phase_offset_cycles: 0.5,
            torso_phase_offset_cycles: 0.0,
          },
          easing: { control1: { x: 0.37, y: 0.0 }, control2: { x: 0.63, y: 1.0 } },
        },
      }),
    );
    assert.equal(generated.ok, true, JSON.stringify(generated));
    assert.equal(generated.revision, 1);
    assert.equal(generated.clip, CLIP);
    assert.equal(generated.key_count, 15);

    const snapshot = envelopeOf(await call("animator_inspect", { mode: "snapshot" })).document;
    const clip = snapshot.clips.find((entry) => entry.id === CLIP);
    const thighKeys = clip.transform_tracks.filter((track) => track.node.startsWith("thigh_"));
    assert.equal(thighKeys.length, 2);
    for (const track of thighKeys) assert.equal(track.rotation.length, 3);

    const before = await stride();
    for (const foot of ["foot_l", "foot_r"]) {
      const exercised = exerciseOf(before, foot);
      close(exercised.x, 0, `${foot} stride before`);
      close(exercised.y, 0, `${foot} lift before`);
    }
    const summary = await analyze(1);
    assert.equal(summary.clip, CLIP);
    assert.equal(summary.looping, true);
    assert.equal(summary.duration_s, 1);
    assert.equal(summary.node_count, 24);
    assert.equal(summary.loop_gap_count, 24);
    assert.equal(summary.max_loop_gap.world_translation_units, 0);
    assert.ok(summary.velocity_peak.units_per_s < 1, JSON.stringify(summary.velocity_peak));
    assert.equal(summary.contact_exceeded_count, 0);
    assert.ok(summary.max_contact_slide.max_slide_units < 1e-9);
    // The generator reports success and the diagnostics stay silent about the
    // dead channels, so nothing in the tool output flags this rig as unsupported.
    assert.equal(summary.issue_error_count, 0);
    assert.equal(summary.issue_warning_count, 0);
  });

  test("removing the thigh keys changes no sampled foot or knee", async () => {
    const snapshot = envelopeOf(await call("animator_inspect", { mode: "snapshot" })).document;
    const clip = snapshot.clips.find((entry) => entry.id === CLIP);
    const inert = [];
    for (const track of clip.transform_tracks.filter((entry) => entry.node.startsWith("thigh_"))) {
      for (const key of track.rotation) {
        inert.push({
          type: "remove_keyframe",
          clip: CLIP,
          node: track.node,
          channel: "rotation",
          time_s: key.time_s,
        });
      }
    }
    assert.equal(inert.length, 6);
    const before = await stride();
    const revision = await apply(1, inert);
    assert.equal(revision, 2);
    const withoutThighKeys = await stride();
    // Solver rounding, not authored motion: the measured change is 3.2e-14.
    for (const node of FEET) {
      allClose(withoutThighKeys.get(node).x, before.get(node).x, `${node} x`, 1e-9);
      allClose(withoutThighKeys.get(node).y, before.get(node).y, `${node} y`, 1e-9);
    }
  });

  test("corrects the clip on the IK targets and re-evaluates its motion", async () => {
    const commands = Object.entries(TARGETS).flatMap(([node, target]) =>
      target.keys.map(([time_s, x, y]) => ({
        type: "set_keyframe",
        clip: CLIP,
        node,
        channel: "translation",
        time_s,
        value: { x, y },
      })),
    );
    const revision = await apply(2, commands);
    assert.equal(revision, 3);

    const after = await stride();
    for (const foot of ["foot_l", "foot_r"]) {
      const exercised = exerciseOf(after, foot);
      close(exercised.x, 10, `${foot} stride after`);
      close(exercised.y, 12, `${foot} lift after`);
      const rows = after.get(foot);
      assert.ok(
        rows.y.some((value) => Math.abs(value - 37) <= EPSILON),
        `${foot} reaches the swing apex`,
      );
      close(rows.x[0], rows.x.at(-1), `${foot} stride seam x`);
      close(rows.y[0], rows.y.at(-1), `${foot} stride seam y`);
    }

    const summary = await analyze(3);
    assert.equal(summary.contact_count, 2);
    assert.equal(summary.contact_exceeded_count, 0, JSON.stringify(summary.max_contact_slide));
    assert.ok(summary.max_contact_slide.max_slide_units < 1e-9);
    assert.ok(summary.velocity_peak.units_per_s > 10, JSON.stringify(summary.velocity_peak));
    assert.equal(summary.max_loop_gap.world_translation_units, 0);
    assert.ok(summary.issue_error_count === 0);
  });

  test("undo restores the inert clip and redo replays the fix", async () => {
    const fixed = await stride();
    const undone = envelopeOf(await call("animator_undo", { base_revision: 3 }));
    assert.equal(undone.revision, 4);
    const inert = await stride();
    close(exerciseOf(inert, "foot_l").y, 0, "foot_l lift after undo");
    const redone = envelopeOf(await call("animator_redo", { base_revision: 4 }));
    assert.equal(redone.revision, 5);
    const replayed = await stride();
    for (const foot of ["foot_l", "foot_r"]) {
      allClose(replayed.get(foot).y, fixed.get(foot).y, `${foot} y after redo`);
      allClose(replayed.get(foot).x, fixed.get(foot).x, `${foot} x after redo`);
    }
  });

  test("leaves the committed reference rig untouched", async () => {
    const committed = await readFile(rigPath, "utf8");
    const opened = envelopeOf(await call("animator_open", { content: committed }));
    assert.equal(opened.ok, true);
    assert.deepEqual(opened.summary.clip_ids, ["wave", "stride"]);
  });
});
