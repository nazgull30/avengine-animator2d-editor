// Cross-rig motion compatibility over the real standalone MCP server.
//
// The check drives `node animator/mcp/server.mjs` over newline-delimited
// JSON-RPC, exactly like an agent session: every read, write and render is one
// advertised tool call, so the surface has no browser, no editor bridge and no
// direct WebAssembly import. A temporary project root holds the file-backed
// motion library, so a clip can be saved on one rig and retargeted onto a
// differently proportioned rig with `animator_motion_library`.
//
// Coverage, in the order the task asks for it:
//
//   1. regenerating motion intent is primary: the same `animator_motion`
//      preset and template are resolved on three proportions of the humanoid
//      reference rig, and `animator_generate` rebuilds the walk cycle there;
//   2. style controls change the resolved timing, and the jump's keyed pelvis
//      translation follows the rig's measured proportions;
//   3. the generated walk plants a foot on every proportion: the support
//      ankle keeps its world height inside a narrow band across the cycle;
//   4. an authored rotation limit clamps the sampled knee under an extreme
//      amplitude and the same range is reported by `animator_inspect` and
//      `animator_analyze`;
//   5. a saved clip retargets onto a 1.4x target through the library, keeps
//      the target's contact points, and leaves the source translation units
//      unscaled, which is the documented drift for mixed proportions;
//   6. unsupported mappings and an unsupported target constraint stack are
//      refused without a write, and `target_stack: "suppress"` makes the
//      constrained transfer possible;
//   7. a measured diagnostic repair accepts a contact-drift step and one undo
//      restores the exact pre-repair document;
//   8. representative native sheets are saved under
//      `runs/cross-rig-native/` for separate visual review, with an index of
//      paths, clips, times, byte counts and SHA-256 values.
//
// Run with:
//   node --test animator/mcp/tests/standalone-cross-rig.mjs
//
// Native sheets need the sidecar built from `consumers/native-preview`; without
// that binary the sheet test reports the gap and writes nothing.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { openMcpServer, repoRoot } from "./stdio-client.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(repoRoot, "runs/cross-rig-native");
const SIDECAR = join(repoRoot, "runs/target/debug/avengine-animator-native-preview");

const HUMAN = JSON.parse(await readFile(join(repoRoot, "reference/humanoid/animator.ron"), "utf8"));
const FLAWED = await readFile(join(repoRoot, "reference/motion-quality/flawed/animator.ron"), "utf8");

const SKIN = "humanoid";
const CLIP = "walk";
const WAVE = "wave";
const TIMES = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
const SHEET_TIMES = [0, 0.2, 0.4, 0.6, 0.8, 1];
const SCALES = [
  { name: "stubby", scale: 0.7 },
  { name: "standard", scale: 1 },
  { name: "tall", scale: 1.4 },
];

/** Rest knee bend and easing shared by every produced clip. */
const EASING = { control1: { x: 0.37, y: 0 }, control2: { x: 0.63, y: 1 } };

const receipt = (label, detail) => console.log(`${label}: ${detail}`);
const clone = (value) => structuredClone(value);

/** Uniformly scale one proportion variant of the humanoid rig.
 *
 * Bone lengths, rest translations, sprite attachments and authored contact
 * points scale together. A skeleton with unscaled sprites is a different rig:
 * the bars stop at reference lengths, so a taller rig shows a seam at every
 * joint and a shorter one paints its shin past its foot.
 */
function proportionDoc(scale) {
  const doc = clone(HUMAN);
  for (const node of doc.skeleton.nodes) {
    for (const channel of ["rest", "local"]) {
      node[channel].translation.x *= scale;
      node[channel].translation.y *= scale;
    }
    if (typeof node.length === "number") node.length *= scale;
  }
  for (const skin of doc.skins) {
    for (const slot of skin.slots) {
      for (const attachment of slot.attachments) {
        attachment.pivot.offset.x *= scale;
        attachment.pivot.offset.y *= scale;
        if (attachment.kind.kind === "rect") {
          attachment.kind.size.x *= scale;
          attachment.kind.size.y *= scale;
        } else if (attachment.kind.kind === "circle") {
          attachment.kind.radius *= scale;
        }
      }
    }
  }
  for (const point of doc.contact_points) {
    point.local.x *= scale;
    point.local.y *= scale;
  }
  return doc;
}

/** One authored knee limit, the shape a rigger adds to stop the knee folding. */
function withKneeLimit(doc) {
  const fixture = clone(doc);
  fixture.constraints = [
    {
      id: "knee_limit",
      name: "Left knee limit",
      enabled: true,
      blend: 1,
      kind: { kind: "rotation_limit", node: "shin_l", min_rad: -0.2, max_rad: 0.2 },
    },
  ];
  return fixture;
}

/** The walk request, with every control expressed in the rig's own units. */
function walkRequest(scale) {
  const leg = 50 * scale;
  return {
    clip: CLIP,
    name: "Walk",
    duration_s: 1,
    bindings: {
      left_leg: "thigh_l",
      right_leg: "thigh_r",
      left_arm: "upper_arm_l",
      right_arm: "upper_arm_r",
      torso: "chest",
    },
    leg_swing_rad: 0.4,
    arm_swing_rad: 0.3,
    torso_bob_units: { x: 0, y: 0.04 * leg },
    phases: {
      leg_phase_offset_cycles: 0.5,
      arm_phase_offset_cycles: 0.5,
      torso_phase_offset_cycles: 0,
    },
    easing: EASING,
    stride_units: leg / 3,
    support_fraction: 0.6,
    lift_units: 0.21 * leg,
    weight_shift_units: 0.05 * leg,
    arm_counter_swing: true,
  };
}

let server;
let root;

const call = (name, args = {}) => server.call(name, args);
const revision = async () => (await call("animator_inspect", {})).revision;
const snapshot = async () => call("animator_inspect", { mode: "snapshot" });

async function openDoc(doc) {
  const opened = await call("animator_open", { content: JSON.stringify(doc) });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  return opened.revision;
}

async function sampleNodes(clip, timeS, nodes) {
  const reply = await call("animator_sample", { clip, skin: SKIN, time_s: timeS, nodes });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return reply.sample.nodes;
}

async function applyTemplate(clip, template, controls = {}) {
  const base = await revision();
  const applied = await call("animator_motion", {
    operation: "apply",
    base_revision: base,
    template,
    controls: { clip, ...controls },
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  return applied;
}

const peakPelvisY = async (clip) => {
  let peak = 0;
  for (const timeS of TIMES) {
    const [pelvis] = await sampleNodes(clip, timeS, ["pelvis"]);
    peak = Math.max(peak, Math.abs(pelvis.local.translation.y));
  }
  return peak;
};

before(async () => {
  root = await mkdtemp(join(tmpdir(), "animator-cross-rig-"));
  const env = { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root };
  if (existsSync(SIDECAR)) {
    env.AVENGINE_ANIMATOR_NATIVE_PREVIEW = SIDECAR;
    env.AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT = repoRoot;
  }
  server = await openMcpServer({ env });
});

after(async () => {
  await server?.close();
});

describe("standalone cross-rig motion compatibility", () => {
  test("the proportion fixture scales sprites and contacts with the rig", () => {
    const reference = new Map(HUMAN.skeleton.nodes.map((node) => [node.id, node]));
    const referenceSkins = new Map(HUMAN.skins.map((skin) => [skin.id, skin]));
    const referenceContacts = new Map(HUMAN.contact_points.map((point) => [point.id, point]));
    for (const { name, scale } of SCALES) {
      const doc = proportionDoc(scale);
      for (const node of doc.skeleton.nodes) {
        const original = reference.get(node.id);
        for (const channel of ["rest", "local"]) {
          assert.ok(
            Math.abs(node[channel].translation.x - original[channel].translation.x * scale) <= 1e-9 &&
              Math.abs(node[channel].translation.y - original[channel].translation.y * scale) <= 1e-9,
            `${name}/${node.id}: the ${channel} translation scales with the rig`,
          );
        }
        if (typeof original.length === "number") {
          assert.ok(
            Math.abs(node.length - original.length * scale) <= 1e-9,
            `${name}/${node.id}: the bone length scales with the rig`,
          );
        }
      }
      for (const skin of doc.skins) {
        const original = referenceSkins.get(skin.id);
        skin.slots.forEach((slot, slotIndex) => {
          slot.attachments.forEach((attachment, index) => {
            const source = original.slots[slotIndex].attachments[index];
            assert.ok(
              Math.abs(attachment.pivot.offset.x - source.pivot.offset.x * scale) <= 1e-9 &&
                Math.abs(attachment.pivot.offset.y - source.pivot.offset.y * scale) <= 1e-9,
              `${name}/${attachment.id}: the sprite pivot scales with the rig`,
            );
            if (source.kind.kind === "rect") {
              assert.ok(
                Math.abs(attachment.kind.size.x - source.kind.size.x * scale) <= 1e-9 &&
                  Math.abs(attachment.kind.size.y - source.kind.size.y * scale) <= 1e-9,
                `${name}/${attachment.id}: the sprite size scales with the rig`,
              );
            } else if (source.kind.kind === "circle") {
              assert.ok(
                Math.abs(attachment.kind.radius - source.kind.radius * scale) <= 1e-9,
                `${name}/${attachment.id}: the sprite radius scales with the rig`,
              );
            }
          });
        });
      }
      for (const point of doc.contact_points) {
        const source = referenceContacts.get(point.id);
        assert.ok(
          Math.abs(point.local.x - source.local.x * scale) <= 1e-9 &&
            Math.abs(point.local.y - source.local.y * scale) <= 1e-9,
          `${name}/${point.id}: the authored contact scales with the rig`,
        );
      }

      // The scaled bars meet at the knee and overlap at the ankle, exactly as
      // the reference rig is authored, so a seam in a sheet is motion error.
      const boneOf = new Map(doc.slots.map((slot) => [slot.id, slot.bone]));
      const lengths = new Map(doc.skeleton.nodes.map((node) => [node.id, node.length]));
      const span = new Map();
      for (const skin of doc.skins) {
        for (const slot of skin.slots) {
          const attachment = slot.attachments[0];
          if (attachment.kind.kind === "rect") {
            span.set(boneOf.get(slot.slot), {
              start: attachment.pivot.offset.x - attachment.kind.size.x / 2,
              end: attachment.pivot.offset.x + attachment.kind.size.x / 2,
            });
          } else if (attachment.kind.kind === "circle") {
            span.set(boneOf.get(slot.slot), {
              start: attachment.pivot.offset.x - attachment.kind.radius,
              end: attachment.pivot.offset.x + attachment.kind.radius,
            });
          }
        }
      }
      for (const side of ["l", "r"]) {
        assert.ok(
          Math.abs(span.get(`thigh_${side}`).end - lengths.get(`thigh_${side}`)) <= 1e-9,
          `${name}: the thigh bar ends at the knee`,
        );
        assert.ok(
          span.get(`shin_${side}`).start <= span.get(`thigh_${side}`).end + 1e-9,
          `${name}: the shin bar starts at the knee`,
        );
        assert.ok(
          span.get(`foot_${side}`).start <= span.get(`shin_${side}`).end + 1e-9,
          `${name}: the foot bar starts at the ankle`,
        );
      }
      for (const point of doc.contact_points) {
        const foot = span.get(point.node);
        assert.ok(
          foot && point.local.x >= foot.start - 1e-9 && point.local.x <= foot.end + 1e-9,
          `${name}/${point.id}: the authored contact stays on its sprite`,
        );
      }
    }
  });

  test("regenerates the same intent on three proportions", async () => {
    const peaks = [];
    const poseHeights = [];
    for (const { name, scale } of SCALES) {
      const doc = proportionDoc(scale);
      await openDoc(doc);

      const catalogue = await call("animator_motion", { operation: "catalogue" });
      assert.equal(catalogue.ok, true, JSON.stringify(catalogue));
      const limb = catalogue.rig.lengths.leg;
      assert.ok(
        Math.abs(limb - 50 * scale) <= 1e-9,
        `${name}: leg length ${limb} should be ${50 * scale}`,
      );
      assert.deepEqual(catalogue.rig.missing, [], `${name}: every role resolves`);

      // An expressive preset is a real write on this rig, scaled to its length.
      const pose = await call("animator_motion", {
        operation: "apply",
        base_revision: await revision(),
        preset: "anticipation",
        amplitude: 1.3,
      });
      assert.equal(pose.ok, true, JSON.stringify(pose));
      assert.deepEqual(pose.skipped, [], `${name}: no preset node is skipped`);
      const posed = (await snapshot()).document;
      const posedPelvis = posed.skeleton.nodes.find((node) => node.id === "pelvis");
      poseHeights.push({ name, scale, y: posedPelvis.local.translation.y });

      // The jump template's keyed pelvis translation is measured, not assumed.
      const jump = await applyTemplate("jump", "jump_in_place", {
        style: "snappy",
        amplitude: 1.2,
      });
      assert.ok(jump.key_count > 0);
      const peak = await peakPelvisY("jump");
      peaks.push({ name, scale, peak, sample: 52 * scale });
      receipt(
        "regenerate",
        `${name} x${scale}: leg ${limb.toFixed(2)} units, jump pelvis peak ${peak.toFixed(2)}`,
      );

      // The same walk intent is rebuilt per proportion, not copied.
      const base = await revision();
      const walk = await call("animator_generate", {
        kind: "walk_cycle",
        base_revision: base,
        request: walkRequest(scale),
      });
      assert.equal(walk.ok, true, JSON.stringify(walk));
      assert.equal(walk.revision, base + 1);
      assert.equal(walk.feedback.length, 0);
      assert.deepEqual(walk.node_ids.sort(), [
        "chest",
        "foot_l",
        "foot_r",
        "pelvis",
        "shin_l",
        "shin_r",
        "thigh_l",
        "thigh_r",
        "upper_arm_l",
        "upper_arm_r",
      ]);
    }

    const standard = peaks.find((entry) => entry.name === "standard");
    const tall = peaks.find((entry) => entry.name === "tall");
    const stubby = peaks.find((entry) => entry.name === "stubby");
    assert.ok(tall.peak > standard.peak * 1.15, "a taller rig moves the pelvis further");
    assert.ok(stubby.peak < standard.peak * 0.9, "a shorter rig moves the pelvis less");
    const standardPose = poseHeights.find((entry) => entry.name === "standard");
    const tallPose = poseHeights.find((entry) => entry.name === "tall");
    const stubbyPose = poseHeights.find((entry) => entry.name === "stubby");
    assert.ok(tallPose.y > standardPose.y && standardPose.y > stubbyPose.y, "the preset crouch follows the rig scale");
    receipt(
      "translation scaling",
      `jump pelvis peak ${stubby.peak.toFixed(2)} / ${standard.peak.toFixed(2)} / ${tall.peak.toFixed(2)}`,
    );
  });

  test("style controls change the resolved amplitude", async () => {
    const peaks = {};
    for (const style of ["soft", "snappy", "heavy"]) {
      await openDoc(proportionDoc(1));
      const applied = await applyTemplate("jump", "jump_in_place", { clip: "jump", style });
      assert.ok(applied.key_count > 0);
      const [pelvis] = await sampleNodes("jump", 0.6, ["pelvis"]);
      peaks[style] = pelvis.local.translation.y;
    }
    assert.ok(peaks.snappy > peaks.soft, `snappy ${peaks.snappy} > soft ${peaks.soft}`);
    assert.ok(peaks.soft > peaks.heavy, `soft ${peaks.soft} > heavy ${peaks.heavy}`);
    receipt(
      "style",
      `pelvis height at 0.6 s: heavy ${peaks.heavy.toFixed(2)}, soft ${peaks.soft.toFixed(2)}, snappy ${peaks.snappy.toFixed(2)}`,
    );
  });

  test("the generated walk plants a foot on every proportion", async () => {
    for (const { name, scale } of SCALES) {
      await openDoc(proportionDoc(scale));
      const generated = await call("animator_generate", {
        kind: "walk_cycle",
        base_revision: 0,
        request: walkRequest(scale),
      });
      assert.equal(generated.ok, true, JSON.stringify(generated));

      const heights = { foot_l: [], foot_r: [] };
      for (let index = 0; index <= 64; index += 1) {
        const timeS = index / 64;
        const nodes = await sampleNodes(CLIP, timeS, ["foot_l", "foot_r"]);
        for (const id of ["foot_l", "foot_r"]) {
          heights[id].push({
            time_s: timeS,
            x: nodes.find((node) => node.id === id).world.tx,
            y: nodes.find((node) => node.id === id).world.ty,
          });
        }
      }
      const leg = 50 * scale;
      const stride = leg / 3;
      const stanceDrift = (rows) => {
        let lowest = 0;
        rows.forEach((row, index) => {
          if (row.y < rows[lowest].y) lowest = index;
        });
        // Locomotion frame: a planted foot keeps world_x + stride * time.
        const window = rows.slice(Math.max(0, lowest - 2), lowest + 3);
        const values = window.map((row) => row.x + stride * row.time_s);
        return {
          minimum: rows[lowest].y,
          drift: Math.max(...values) - Math.min(...values),
        };
      };
      for (const id of ["foot_l", "foot_r"]) {
        const measured = stanceDrift(heights[id]);
        assert.ok(
          measured.drift <= leg * 0.02,
          `${name}/${id}: stance drift ${measured.drift.toFixed(3)} of leg ${leg.toFixed(1)}`,
        );
        assert.ok(
          measured.minimum <= leg * 0.12,
          `${name}/${id}: the foot reaches the ground (lowest ${measured.minimum.toFixed(2)})`,
        );
        receipt(
          "contacts",
          `${name}/${id}: lowest ${measured.minimum.toFixed(2)}, stance drift ${measured.drift.toExponential(2)} of leg ${leg.toFixed(1)}`,
        );
      }
      // The request alternates the legs, so one foot stays in a short band of
      // the cycle's lowest point at every sample; a synchronized request lifts
      // both feet together and would show as a body bobbing off the baseline.
      const lowest = heights.foot_l.map((row, index) =>
        Math.min(row.y, heights.foot_r[index].y),
      );
      const cycleLow = Math.min(...lowest);
      heights.foot_l.forEach((row, index) => {
        assert.ok(
          lowest[index] - cycleLow <= leg * 0.05,
          `${name}: both feet leave the ground at ${row.time_s.toFixed(3)} s`,
        );
      });
      assert.ok(
        Math.abs(heights.foot_l[0].y - heights.foot_r[0].y) >= leg * 0.1,
        `${name}: the legs start out of phase`,
      );

      // The authored support points survive generation unchanged.
      const contacts = await call("animator_inspect", { mode: "contact_points", clip: CLIP, time_s: 0.5 });
      assert.equal(contacts.ok, true, JSON.stringify(contacts));
      assert.ok(contacts.points.length >= 6, `${name}: authored contact points remain`);
    }
  });

  test("an authored limit clamps the sampled knee and is reported", async () => {
    await openDoc(withKneeLimit(proportionDoc(1)));
    const limits = await call("animator_inspect", { mode: "limits", node: "shin_l" });
    assert.equal(limits.ok, true, JSON.stringify(limits));
    assert.equal(limits.limits.length, 1);
    assert.equal(limits.limits[0].enforced, true);
    const refused = await call("animator_inspect", {
      mode: "limits",
      node: "shin_l",
      rotation_rad: 1,
    });
    assert.equal(refused.limits[0].accepts, false);

    const applied = await call("animator_motion", {
      operation: "apply",
      base_revision: 0,
      template: "jump_in_place",
      controls: { clip: "jump", amplitude: 2 },
    });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    let maxShin = 0;
    for (const timeS of applied.key_times) {
      const [shin] = await sampleNodes("jump", timeS, ["shin_l"]);
      maxShin = Math.max(maxShin, Math.abs(shin.local.rotation_rad));
    }
    assert.ok(maxShin <= 0.2 + 1e-9, `the sampled knee stays clamped, measured ${maxShin}`);

    const analyzed = await call("animator_analyze", {
      clip: "jump",
      skin: SKIN,
      sample_count: 65,
      mode: "summary",
      joint_limits: [{ node: "shin_l", min_rad: -0.2, max_rad: 0.2 }],
    });
    assert.equal(analyzed.ok, true, JSON.stringify(analyzed));
    assert.ok(analyzed.summary.joint_limit_count >= 1);
    assert.ok(analyzed.summary.joint_limit_violated_count >= 1);
    assert.equal(analyzed.summary.max_joint_deviation.violated, true);
    receipt(
      "limits",
      `knee clamped at ${maxShin.toFixed(3)} rad; analyze sees the same range violated`,
    );
  });

  test("retargets a saved clip through the library and keeps contacts", async () => {
    // Save one generated walk on the source rig.
    await openDoc(proportionDoc(1));
    const sourceWalk = await call("animator_generate", {
      kind: "walk_cycle",
      base_revision: 0,
      request: walkRequest(1),
    });
    assert.equal(sourceWalk.ok, true, JSON.stringify(sourceWalk));
    const saved = await call("animator_motion_library", {
      action: "save",
      base_revision: 1,
      label: "Cross-rig walk",
      clip: CLIP,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const entry = saved.entry;

    // Pick the frame with the largest pelvis excursion from rest, so the
    // transfer's translation rule is actually exercised.
    const sourceRest = { x: 0, y: 52 };
    let chosen = { time: 0.5, delta: { x: 0, y: 0 } };
    let magnitude = 0;
    for (const timeS of TIMES) {
      const [pelvis] = await sampleNodes(CLIP, timeS, ["pelvis"]);
      const delta = {
        x: pelvis.local.translation.x - sourceRest.x,
        y: pelvis.local.translation.y - sourceRest.y,
      };
      if (Math.hypot(delta.x, delta.y) > magnitude) {
        magnitude = Math.hypot(delta.x, delta.y);
        chosen = { time: timeS, delta };
      }
    }
    assert.ok(magnitude > 0.5, `the source keys a pelvis offset, got ${magnitude}`);
    const sourcePelvis = (await sampleNodes(CLIP, chosen.time, ["pelvis"]))[0].local.translation;
    const sourceContacts = await call("animator_inspect", {
      mode: "contact_points",
      clip: CLIP,
      time_s: chosen.time,
    });
    assert.equal(sourceContacts.ok, true, JSON.stringify(sourceContacts));

    // Retarget onto a 1.4x rig through the standalone library tool only.
    await openDoc(proportionDoc(1.4));
    const applied = await call("animator_motion_library", {
      action: "apply",
      base_revision: 0,
      id: entry.id,
      updated_at: entry.updated_at,
      target_clip: "rt_walk",
      target_stack: "suppress",
      bake_fps: 30,
    });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.revision, 1);
    assert.equal(applied.clip_id, "rt_walk");
    assert.equal(applied.unmatched.length, 0);
    assert.ok(applied.mapped >= 6);

    const targetPelvis = (await sampleNodes("rt_walk", chosen.time, ["pelvis"]))[0].local.translation;
    // The documented rule is `target_rest + (source_key - source_rest)`:
    // the rest offset scales with the rig, the animated delta does not.
    const targetRest = { x: sourceRest.x * 1.4, y: sourceRest.y * 1.4 };
    assert.ok(
      Math.abs(targetPelvis.x - (targetRest.x + chosen.delta.x)) <= 1e-6 &&
        Math.abs(targetPelvis.y - (targetRest.y + chosen.delta.y)) <= 1e-6,
      `translation keeps the source delta (${JSON.stringify(targetPelvis)} vs ${JSON.stringify(targetRest)} + ${JSON.stringify(chosen.delta)})`,
    );
    const proportional = { x: sourcePelvis.x * 1.4, y: sourcePelvis.y * 1.4 };
    const pelvisDrift = Math.hypot(targetPelvis.x - proportional.x, targetPelvis.y - proportional.y);
    assert.ok(pelvisDrift > 1e-6, `uniform rest offsets do not make the delta proportional, drift ${pelvisDrift}`);

    const targetContacts = await call("animator_inspect", {
      mode: "contact_points",
      clip: "rt_walk",
      time_s: chosen.time,
    });
    assert.equal(targetContacts.ok, true, JSON.stringify(targetContacts));
    assert.equal(
      targetContacts.points.length,
      sourceContacts.points.length,
      "the target keeps its own authored contact points",
    );
    const contactIds = targetContacts.points.map((point) => point.id).sort();
    assert.deepEqual(contactIds, ["heel_l", "heel_r", "palm_l", "palm_r", "toe_l", "toe_r"]);

    // The same unscaled delta shows up at the support contact: a purely
    // proportional copy would put the heel 1.4x further out.
    const sourceHeel = sourceContacts.points.find((point) => point.id === "heel_l").world;
    const targetHeel = targetContacts.points.find((point) => point.id === "heel_l").world;
    const drift = Math.hypot(targetHeel.x - sourceHeel.x * 1.4, targetHeel.y - sourceHeel.y * 1.4);
    assert.ok(drift > 1e-6, `the contact drifts from the proportional copy, measured ${drift}`);

    // One undo removes the transferred clip whole.
    const undone = await call("animator_undo", { base_revision: 1 });
    assert.deepEqual(undone, { ok: true, revision: 2 });
    const reverted = await snapshot();
    assert.equal(reverted.document.clips.length, 0);
    receipt(
      "retarget",
      `1.4x transfer at ${chosen.time.toFixed(2)} s: mapped ${applied.mapped} joints, 6 contacts, pelvis drift ${pelvisDrift.toFixed(3)}, contact drift ${drift.toFixed(3)}`,
    );
  });

  test("refuses unsupported mappings and constraint stacks without writing", async () => {
    await openDoc(proportionDoc(1));
    await applyTemplate(WAVE, "gesture_wave", { style: "heavy" });
    const entry = (
      await call("animator_motion_library", {
        action: "save",
        base_revision: 1,
        label: "Mapping fixture",
        clip: WAVE,
      })
    ).entry;

    // An explicit mapping to a node the target does not have.
    await openDoc(proportionDoc(1.4));
    const unknown = await call("animator_motion_library", {
      action: "apply",
      base_revision: 0,
      id: entry.id,
      target_clip: "unknown",
      node_map: { upper_arm_r: "missing_bone" },
    }).catch((error) => JSON.parse(error.message.replace(/^animator_motion_library: /, "")));
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error.code, "unknown_id");
    assert.equal(unknown.revision, 0);

    // Two source joints claiming one target joint.
    const duplicate = await call("animator_motion_library", {
      action: "apply",
      base_revision: 0,
      id: entry.id,
      target_clip: "duplicate",
      node_map: { upper_arm_l: "head", head: "head" },
    }).catch((error) => JSON.parse(error.message.replace(/^animator_motion_library: /, "")));
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.error.code, "invalid_argument");
    assert.equal(duplicate.revision, 0);

    // A constrained target needs an explicit target-stack policy.
    await openDoc(withKneeLimit(proportionDoc(1)));
    const strict = await call("animator_motion_library", {
      action: "apply",
      base_revision: 0,
      id: entry.id,
      target_clip: "strict",
    }).catch((error) => JSON.parse(error.message.replace(/^animator_motion_library: /, "")));
    assert.equal(strict.ok, false);
    assert.equal(strict.error.code, "retarget_error");
    assert.equal(strict.revision, 0);

    const suppressed = await call("animator_motion_library", {
      action: "apply",
      base_revision: 0,
      id: entry.id,
      target_clip: "suppressed",
      target_stack: "suppress",
    });
    assert.equal(suppressed.ok, true, JSON.stringify(suppressed));
    const document = (await snapshot()).document;
    const transferred = document.clips.find((clip) => clip.id === "suppressed");
    assert.equal(transferred.influence_tracks.length, 1);
    assert.equal(transferred.influence_tracks[0].constraint, "knee_limit");
    receipt(
      "unsupported",
      "unknown id and duplicate claim refused; constrained target needs suppress",
    );
  });

  test("a measured repair keeps an accepted step and one undo restores it", async () => {
    const opened = await call("animator_open", { content: FLAWED });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    const before = await snapshot();

    const applied = await call("animator_apply", {
      base_revision: 0,
      commands: [
        {
          type: "correct_contact_drift",
          clip: "sliding_plant",
          skin: "bench",
          node: "tip",
          start_s: 0.3,
          end_s: 0.9,
        },
      ],
      motion_repair: {
        sample_count: 65,
        thresholds: { joint_break_units: 0.5, speed_units_per_s: 500 },
        contact_windows: [{ node: "tip", start_s: 0.3, end_s: 0.9, max_slide_units: 1 }],
      },
    });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.revision, 1);
    assert.equal(applied.repair.accepted, 1);
    assert.equal(applied.repair.steps[0].verdict, "improved");
    assert.equal(applied.repair.stop, "exhausted");

    const undone = await call("animator_undo", { base_revision: 1 });
    assert.deepEqual(undone, { ok: true, revision: 2 });
    const after = await snapshot();
    assert.equal(after.revision, 2);
    assert.deepEqual(after.document, before.document);
    receipt("repair", "contact drift step accepted; one undo restored the exact document");
  });

  test("saves representative native sheets for separate visual review", { skip: !existsSync(SIDECAR) }, async () => {
    await mkdir(OUT_DIR, { recursive: true });
    const entries = [];

    const capture = async (name, clip, times) => {
      const reply = await server.callRaw("animator_native_preview", {
        project: "reference/humanoid",
        clip,
        skin: SKIN,
        times_s: times,
        cell_width: 192,
        cell_height: 192,
        columns: times.length,
      });
      assert.equal(reply.isError, false, JSON.stringify(reply.content?.[0]));
      const image = reply.content.find((part) => part.type === "image");
      assert.ok(image, `${name}: the preview returned an image block`);
      const bytes = Buffer.from(image.data, "base64");
      const path = join(OUT_DIR, `${name}.png`);
      await writeFile(path, bytes);
      const entry = {
        name,
        path,
        clip,
        times_s: times,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
      entries.push(entry);
      return entry;
    };

    for (const { name, scale } of SCALES) {
      await openDoc(proportionDoc(scale));
      const walk = await call("animator_generate", {
        kind: "walk_cycle",
        base_revision: 0,
        request: walkRequest(scale),
      });
      assert.equal(walk.ok, true, JSON.stringify(walk));
      await capture(`walk-${name}`, CLIP, SHEET_TIMES);
    }

    // One retargeted sheet, so the visual reviewer sees the transferred clip.
    await openDoc(proportionDoc(1));
    await applyTemplate(WAVE, "gesture_wave", { style: "heavy" });
    const entry = (
      await call("animator_motion_library", {
        action: "save",
        base_revision: 1,
        label: "Sheet wave",
        clip: WAVE,
      })
    ).entry;
    await openDoc(proportionDoc(1.4));
    const transferred = await call("animator_motion_library", {
      action: "apply",
      base_revision: 0,
      id: entry.id,
      target_clip: "rt_wave",
      target_stack: "suppress",
      bake_fps: 30,
    });
    assert.equal(transferred.ok, true, JSON.stringify(transferred));
    await capture("retarget-wave-1.4x", "rt_wave", [0, 0.3, 0.6, 0.9, 1.2, 1.5]);

    const index = {
      format: 1,
      generated_at: new Date().toISOString(),
      tool: "animator_native_preview over standalone stdio MCP",
      sheets: entries,
    };
    await writeFile(join(OUT_DIR, "index.json"), `${JSON.stringify(index, null, 2)}\n`);
    for (const sheet of entries) {
      receipt("sheet", `${sheet.path} (${sheet.clip}, ${sheet.bytes} B, sha256 ${sheet.sha256.slice(0, 12)})`);
    }
    assert.equal(entries.length, 4);
  });
});
