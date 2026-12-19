// Parametric motion and expressive pose presets over MCP.
//
//   node --test animator/mcp/tests/parametric-motion.mjs
//
// The check drives the real `node server.mjs` stdio process, so the commands the
// parametric layer emits are applied by the shipped tools: one `animator_patch`
// that creates a clip or poses a rig, then one `animator_apply` batch of
// `set_keyframe` commands. Nothing here needs a browser, a Cargo build or a
// network call.
//
// Covered: semantic roles resolved from annotations and from bone names on three
// different reference rigs, proportions measured from the target rig, editable
// keys for every jump, action and gesture template, the timing, amplitude, style,
// bend and travel controls, expressive pose presets, authoring locks refusing a
// generated batch, and undo returning the exact original document.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { buildMotion, buildPose, MOTION_TEMPLATES, POSE_PRESETS, resolveRigRoles } from "../parametric-motion.mjs";
import { openMcpServer, repoRoot } from "./stdio-client.mjs";

const HUMAN = await readFile(join(repoRoot, "reference/humanoid/animator.ron"), "utf8");
const MARIONETTE = await readFile(join(repoRoot, "reference/marionette/animator.ron"), "utf8");
const CHAIN = await readFile(join(repoRoot, "reference/chain/animator.ron"), "utf8");

const TEMPLATE_NAMES = Object.keys(MOTION_TEMPLATES);
const GROUNDED_TEMPLATES = TEMPLATE_NAMES.filter((name) => !name.startsWith("jump_"));

let server;

before(async () => {
  server = await openMcpServer();
  const opened = await server.call("animator_open", { content: HUMAN });
  assert.equal(opened.ok, true, JSON.stringify(opened));
});

after(async () => {
  await server?.close();
});

async function documentOf() {
  return (await server.call("animator_inspect", { mode: "snapshot" })).document;
}

async function revision() {
  return (await server.call("animator_inspect", {})).revision;
}

async function sampleWorld(clip, time, node) {
  const reply = await server.call("animator_sample", { clip, skin: "humanoid", time_s: time });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return reply.sample.nodes.find((entry) => entry.id === node).world;
}

/** Apply one template through the two existing tools. */
async function applyTemplate(template, controls = {}) {
  const document = await documentOf();
  const built = buildMotion(document, { template, controls });
  assert.equal(built.ok, true, JSON.stringify(built.error));
  const patched = await server.call("animator_patch", {
    base_revision: await revision(),
    operations: built.patch.operations,
  });
  assert.equal(patched.ok, true, JSON.stringify(patched.error));
  const applied = await server.call("animator_apply", {
    base_revision: patched.revision,
    commands: built.commands,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied.error));
  return { built, revision: applied.revision };
}

const keyedTimes = (commands) => [...new Set(commands.map((command) => command.time_s))].sort((a, b) => a - b);

describe("rig role resolution", () => {
  test("reads annotated roles and measures the humanoid proportions", async () => {
    const rig = resolveRigRoles(await documentOf());
    assert.equal(rig.ok, true);
    assert.equal(rig.roles.pelvis, "pelvis");
    assert.equal(rig.roles.hand_r, "hand_r");
    assert.equal(rig.roles.foot_l, "foot_l");
    assert.deepEqual(
      { thigh: rig.lengths.thigh, shin: rig.lengths.shin, leg: rig.lengths.leg, arm: rig.proportions.arm },
      { thigh: 26, shin: 24, leg: 50, arm: 40 },
    );
    assert.deepEqual(rig.missing, []);
    assert.equal(rig.capabilities.grounded, true);
    assert.equal(rig.capabilities.arm_l, true);
  });

  test("falls back to the name grammar on another reference rig", async () => {
    const rig = resolveRigRoles(await snapshotOf(MARIONETTE));
    await reopenHumanoid();
    assert.equal(rig.ok, true);
    assert.equal(rig.roles.pelvis, "hips");
    assert.equal(rig.roles.thigh_l, "thigh_l");
    assert.equal(rig.roles.foot_r, "foot_r");
    assert.ok(rig.lengths.leg > 0);
    assert.equal(rig.capabilities.arm_l, true);
  });

  test("reports the roles a rig does not carry instead of guessing", async () => {
    const rig = resolveRigRoles(await snapshotOf(CHAIN));
    assert.equal(rig.ok, true);
    assert.equal(rig.roles.root, "root");
    assert.ok(rig.missing.includes("pelvis"));
    assert.ok(rig.missing.includes("hand_l"));
    assert.equal(rig.capabilities.grounded, false);
    const built = buildMotion(rig.document ?? (await documentOf()), { template: "gesture_wave" });
    assert.equal(built.ok, false);
    assert.equal(built.error.code, "missing_roles");
    await reopenHumanoid();
  });

  test("annotations resolve through the stored node reference, not the id spelling", async () => {
    // The committed rig stores `target.node`; a composed document may still
    // carry `target.id`. Neither may be guessed at, so both spellings resolve
    // and a rig whose ids carry no role word still finds its roles.
    const hand = (id, parent, x) => ({
      id,
      parent,
      rest: { translation: { x, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
      length: 10,
    });
    const document = {
      skeleton: { nodes: [hand("a", null, 0), hand("b", "a", 10), hand("c", "b", 10)] },
      annotations: [
        { target: { kind: "node", node: "a" }, roles: ["pelvis"] },
        { target: { kind: "node", node: "b" }, roles: ["chest"] },
        { target: { kind: "node", id: "c" }, roles: ["head", "hand_l"] },
      ],
    };
    const rig = resolveRigRoles(document);
    assert.equal(rig.ok, true);
    assert.equal(rig.roles.pelvis, "a");
    assert.equal(rig.roles.chest, "b");
    assert.equal(rig.roles.head, "c");
    assert.equal(rig.roles.hand_l, "c", "a role token carries its own side");
    assert.ok(rig.warnings.length > 0, "a rig without legs says so");
  });
});

describe("parametric motion templates", () => {
  test("applies every jump, action and gesture template with editable keys", async () => {
    for (const template of TEMPLATE_NAMES) {
      const { built } = await applyTemplate(template, { clip: template });
      assert.equal(built.kind, MOTION_TEMPLATES[template].kind);
      assert.ok(built.commands.length > 0, `${template} emitted no keys`);
      assert.ok(
        built.commands.every((command) => command.type === "set_keyframe"),
        `${template} emits ordinary keyframe commands`,
      );
      const page = await server.call("animator_inspect", { mode: "clip_keys", clip: built.clip.id, limit: 128 });
      assert.equal(page.ok, true, JSON.stringify(page.error));
      assert.ok(page.total > 0, `${template} wrote no visible key`);
      assert.equal(page.duration_s, built.clip.duration_s);
    }
  });

  test("keeps the planted feet on the ground for every grounded template", async () => {
    for (const template of GROUNDED_TEMPLATES) {
      const clip = MOTION_TEMPLATES[template];
      let lowest = Infinity;
      let highest = -Infinity;
      for (let index = 0; index <= 24; index += 1) {
        const time = (clip.base_duration_s * index) / 24;
        const points = await server.call("animator_inspect", { mode: "contact_points", clip: template, time_s: time });
        for (const point of points.points.filter((entry) => entry.kind === "support")) {
          lowest = Math.min(lowest, point.world.y);
          highest = Math.max(highest, point.world.y);
        }
      }
      assert.ok(lowest >= -1, `${template} sinks ${lowest.toFixed(2)} below the floor`);
      assert.ok(highest <= 1, `${template} lifts a support ${highest.toFixed(2)} off the floor`);
    }
  });

  test("lifts the feet during the airborne phase of a jump", async () => {
    for (const template of ["jump_in_place", "jump_forward"]) {
      const clip = MOTION_TEMPLATES[template];
      const apex = built_at(template, 0.45);
      const points = await server.call("animator_inspect", {
        mode: "contact_points",
        clip: template,
        time_s: apex.at * clip.base_duration_s,
      });
      const highest = Math.max(...points.points.map((point) => point.world.y));
      assert.ok(highest > 10, `${template} apex only reaches ${highest.toFixed(2)}`);
    }
  });

  test("hands clear the torso at impact and bracket the body on landing", async () => {
    for (const template of ["action_chop", "action_push", "jump_in_place", "jump_forward"]) {
      const clip = `silhouette_${template}`;
      const applied = await server.call("animator_motion", {
        operation: "apply", base_revision: await revision(), template, controls: { clip },
      });
      assert.equal(applied.ok, true, JSON.stringify(applied.error));
      for (const [index, { preset }] of MOTION_TEMPLATES[template].phases.entries()) {
        if (!["strike", "strike_deep", "push_extend", "push_hold", "touchdown", "absorb"].includes(preset)) continue;
        const time = applied.key_times[index];
        const [left, right, pelvis] = await Promise.all(
          ["hand_l", "hand_r", "pelvis"].map(async (node) => (await sampleWorld(clip, time, node)).tx),
        );
        const label = `${template}/${preset}`;
        assert.ok(right - left > 12, `${label}: separate the hands`);
        assert.ok(right > pelvis + 12, `${label}: show the leading hand`);
        if (template.startsWith("jump_")) assert.ok(left < pelvis - 12, `${label}: open the trailing arm`);
        else assert.ok(left > pelvis + 12, `${label}: clear the hips`);
      }
      assert.equal((await server.call("animator_undo", { base_revision: applied.revision })).ok, true);
    }
  });

  test("the timing control scales every authored key proportionally", async () => {
    const document = await documentOf();
    const base = buildMotion(document, { template: "jump_in_place", controls: { clip: "timing_base" } });
    const slow = buildMotion(document, {
      template: "jump_in_place",
      controls: { clip: "timing_slow", timing: { tempo: 2 } },
    });
    const fast = buildMotion(document, {
      template: "jump_in_place",
      controls: { clip: "timing_fast", timing: { duration_s: 0.5 } },
    });
    assert.equal(slow.clip.duration_s, base.clip.duration_s * 2);
    assert.equal(fast.clip.duration_s, 0.5);
    const baseTimes = keyedTimes(base.commands);
    const slowTimes = keyedTimes(slow.commands);
    assert.equal(slowTimes.length, baseTimes.length);
    for (const [index, time] of baseTimes.entries()) {
      assert.ok(Math.abs(slowTimes[index] - time * 2) < 1e-6, `key ${index} did not scale`);
    }
    const last = Math.max(...fast.commands.map((command) => command.time_s));
    assert.ok(last <= 0.5 + 1e-9, "a shorter clip keeps every key inside its duration");
    assert.equal(buildMotion(document, { template: "jump_in_place", controls: { timing: { tempo: 0 } } }).error.code, "invalid_argument");
  });

  test("the amplitude control scales pose and lift together", async () => {
    const document = await documentOf();
    const low = buildMotion(document, { template: "jump_in_place", controls: { clip: "amp_low", amplitude: 0.6 } });
    const high = buildMotion(document, { template: "jump_in_place", controls: { clip: "amp_high", amplitude: 1.4 } });
    const apexOf = (built) => {
      const pelvis = built.commands.filter((command) => command.channel === "translation");
      return Math.max(...pelvis.map((command) => command.value.y));
    };
    assert.ok(apexOf(high) > apexOf(low), "a larger amplitude lifts the pelvis higher");
    // A thigh key is `rest.rotation + bend`, so the most bent key is the largest value.
    const legAngle = (built) => Math.max(...built.commands.filter((command) => command.node === "thigh_l").map((command) => command.value));
    assert.ok(legAngle(high) > legAngle(low), "a larger amplitude bends the knee further");
    assert.equal(
      buildMotion(document, { template: "gesture_wave", controls: { amplitude: 5 } }).error.code,
      "invalid_argument",
    );
  });

  test("the style control changes both the easing and the airborne lift", async () => {
    const document = await documentOf();
    const soft = buildMotion(document, { template: "jump_in_place", controls: { style: "soft" } });
    const snappy = buildMotion(document, { template: "jump_in_place", controls: { style: "snappy" } });
    const heavy = buildMotion(document, { template: "jump_in_place", controls: { style: "heavy" } });
    const firstEase = (built) =>
      built.commands.find((command) => command.channel === "rotation" && command.interpolation.mode === "cubic_bezier")
        .interpolation.control1.x;
    assert.notEqual(firstEase(soft), firstEase(snappy));
    const apex = (built) => Math.max(...built.commands.filter((command) => command.channel === "translation").map((command) => command.value.y));
    assert.ok(apex(snappy) > apex(heavy), "a heavy style keeps the jump closer to the ground");
    assert.equal(
      buildMotion(document, { template: "jump_in_place", controls: { style: "wobbly" } }).error.code,
      "invalid_argument",
    );
  });

  test("the bend and travel controls move the stance and the distance", async () => {
    const document = await documentOf();
    const straight = buildMotion(document, { template: "action_chop", controls: { bend: 0.2 } });
    const deep = buildMotion(document, { template: "action_chop", controls: { bend: 1.6 } });
    const lowestPelvis = (built) => Math.min(...built.commands.filter((command) => command.channel === "translation").map((command) => command.value.y));
    assert.ok(lowestPelvis(deep) < lowestPelvis(straight), "a deeper bend drops the pelvis");

    const short = buildMotion(document, { template: "jump_forward", controls: { travel: 10 } });
    const long = buildMotion(document, { template: "jump_forward", controls: { travel: 60 } });
    const furthest = (built) => Math.max(...built.commands.filter((command) => command.channel === "translation").map((command) => command.value.x));
    assert.ok(furthest(long) > furthest(short));
    assert.equal(furthest(short) < 12, true);
  });

  test("proportions come from the target rig, not from a constant", async () => {
    const document = await documentOf();
    const tall = structuredClone(document);
    for (const node of tall.skeleton.nodes) {
      if (node.id === "thigh_l" || node.id === "thigh_r") node.length = 52;
      if (node.id === "shin_l" || node.id === "shin_r") node.length = 48;
    }
    const base = buildMotion(document, { template: "jump_in_place", controls: { clip: "scale_base" } });
    const scaled = buildMotion(tall, { template: "jump_in_place", controls: { clip: "scale_tall" } });
    assert.equal(scaled.proportions.leg, 100);
    const apex = (built) => Math.max(...built.commands.filter((command) => command.channel === "translation").map((command) => command.value.y));
    assert.ok(apex(scaled) > apex(base), "a longer leg gives a taller jump for the same style");
  });

  test("a custom phase table replaces the phrasing", async () => {
    const document = await documentOf();
    const custom = buildMotion(document, {
      template: "gesture_nod",
      controls: { clip: "nod_custom", phases: [{ at: 0, preset: "neutral" }, { at: 0.5, preset: "nod_down" }, { at: 1, preset: "neutral" }] },
    });
    assert.equal(custom.ok, true, JSON.stringify(custom.error));
    assert.equal(custom.phases.length, 3);
    assert.equal(keyedTimes(custom.commands).length, 3);
    assert.equal(
      buildMotion(document, { template: "gesture_nod", controls: { phases: [{ at: 0.5, preset: "no_such_pose" }] } }).error.code,
      "invalid_argument",
    );
  });

  test("an unknown template or control is refused before any write", async () => {
    const document = await documentOf();
    const before = await revision();
    assert.equal(buildMotion(document, { template: "moonwalk" }).error.code, "unknown_template");
    assert.equal(buildMotion(document, { template: "jump_in_place", controls: { wobble: 2 } }).error.code, "invalid_argument");
    assert.equal(await revision(), before);
  });
});

describe("expressive pose presets", () => {
  test("every preset becomes one atomic node pose", async () => {
    const document = await documentOf();
    for (const preset of Object.keys(POSE_PRESETS)) {
      const built = buildPose(document, { preset });
      assert.equal(built.ok, true, JSON.stringify(built.error));
      assert.equal(built.preset, preset);
      assert.ok(Array.isArray(built.ops));
      for (const op of built.ops) {
        assert.equal(op.op, "update");
        assert.equal(op.kind, "node");
        assert.ok(op.fields.local, `${preset}/${op.id} carries a complete local transform`);
      }
    }
  });

  test("applying a preset moves the rig and undoes to the exact original bytes", async () => {
    const original = await documentOf();
    const built = buildPose(original, { preset: "anticipation", amplitude: 1.3 });
    assert.ok(built.ops.length > 4);
    const patched = await server.call("animator_patch", {
      base_revision: await revision(),
      operations: built.ops,
    });
    assert.equal(patched.ok, true, JSON.stringify(patched.error));

    const posed = await documentOf();
    const before = original.skeleton.nodes.find((node) => node.id === "thigh_l").local.rotation_rad;
    const after = posed.skeleton.nodes.find((node) => node.id === "thigh_l").local.rotation_rad;
    assert.notEqual(after, before, "the posed thigh rotates");

    const undone = await server.call("animator_undo", { base_revision: patched.revision });
    assert.equal(undone.ok, true, JSON.stringify(undone.error));
    assert.deepEqual(await documentOf(), original);
  });

  test("a preset names the roles it skipped on a rig without them", async () => {
    const chain = await snapshotOf(CHAIN);
    try {
      const built = buildPose(chain, { preset: "anticipation" });
      assert.equal(built.ok, true);
      assert.ok(built.skipped.includes("thigh_l"), JSON.stringify(built.skipped));
      assert.ok(built.skipped.includes("head"));
      assert.equal(buildPose(chain, { preset: "no_pose" }).error.code, "unknown_preset");
    } finally {
      await reopenHumanoid();
    }
  });
});

describe("locks, revisions and undo", () => {
  test("a locked bone refuses the generated batch and changes nothing", async () => {
    const locked = await server.call("animator_apply", {
      base_revision: await revision(),
      command: { type: "set_locked_bones", nodes: ["hand_r"] },
    });
    assert.equal(locked.ok, true, JSON.stringify(locked.error));
    try {
      const before = await documentOf();
      const built = buildMotion(before, { template: "gesture_wave", controls: { clip: "locked_wave" } });
      const patched = await server.call("animator_patch", {
        base_revision: locked.revision,
        operations: built.patch.operations,
      });
      assert.equal(patched.ok, true, JSON.stringify(patched.error));
      // The store refuses the whole batch: nothing of it is written.
      const refused = await server
        .call("animator_apply", { base_revision: patched.revision, commands: built.commands })
        .then(() => undefined)
        .catch((error) => error);
      assert.ok(refused, "a locked bone must refuse the generated batch");
      assert.match(String(refused.message), /locked/);

      const page = await server.call("animator_inspect", { mode: "clip_keys", clip: "locked_wave", limit: 8 });
      assert.equal(page.ok, true, JSON.stringify(page.error));
      assert.equal(page.total, 0, "the refused batch left no key behind");
    } finally {
      const unlocked = await server.call("animator_apply", {
        base_revision: await revision(),
        command: { type: "set_locked_bones", nodes: [] },
      });
      assert.equal(unlocked.ok, true, JSON.stringify(unlocked.error));
    }
  });

  test("applying a clip and undoing twice restores the original document", async () => {
    const original = await documentOf();
    const { revision: afterKeys, built } = await applyTemplate("gesture_point", { clip: "undo_point" });
    assert.ok(built.commands.length > 0);

    const undoKeys = await server.call("animator_undo", { base_revision: afterKeys });
    assert.equal(undoKeys.ok, true);
    const withoutKeys = await documentOf();
    const clip = withoutKeys.clips.find((entry) => entry.id === "undo_point");
    assert.ok(clip, "the created clip still exists after undoing its keys");
    assert.equal(clip.transform_tracks?.length ?? 0, 0);

    const undoClip = await server.call("animator_undo", { base_revision: undoKeys.revision });
    assert.equal(undoClip.ok, true);
    assert.deepEqual(await documentOf(), original);
  });

  test("two templates can share one rig without touching each other keys", async () => {
    await applyTemplate("gesture_nod", { clip: "shared_nod" });
    await applyTemplate("gesture_shrug", { clip: "shared_shrug" });
    const nod = await server.call("animator_inspect", { mode: "clip_keys", clip: "shared_nod", limit: 128 });
    const shrug = await server.call("animator_inspect", { mode: "clip_keys", clip: "shared_shrug", limit: 128 });
    assert.ok(nod.total > 0 && shrug.total > 0);
    const nodNodes = new Set(nod.keys.map((key) => key.node));
    const shrugNodes = new Set(shrug.keys.map((key) => key.node));
    assert.ok(!nodNodes.has("upper_arm_l"), "the nod does not key an arm");
    assert.ok(shrugNodes.has("upper_arm_l"), "the shrug does key an arm");
  });
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** The phase nearest a fraction, for asserting on a template without keys. */
function built_at(template, fraction) {
  const phases = MOTION_TEMPLATES[template].phases;
  return phases.reduce((best, entry) => (Math.abs(entry.at - fraction) < Math.abs(best.at - fraction) ? entry : best));
}

/** Load one fixture document into the session and read its snapshot. */
async function snapshotOf(text) {
  const opened = await server.call("animator_open", { content: text });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  return (await server.call("animator_inspect", { mode: "snapshot" })).document;
}

/** Return the session to the humanoid rig for the next check. */
async function reopenHumanoid() {
  const opened = await server.call("animator_open", { content: HUMAN });
  assert.equal(opened.ok, true, JSON.stringify(opened));
}
