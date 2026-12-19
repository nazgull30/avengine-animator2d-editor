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
//   8. uniform scaling is the control. The same walk on 0.7x, 1x and 1.4x rigs
//      renders one sheet, because the sidecar fits the camera to each project and
//      rescales the difference away. The documents, keys and sampled contacts do
//      differ in units, so an equal sheet here is camera normalization, not a
//      reused document or clip. One antialiased threshold pixel in one cell may
//      fall on either side of the ink cut at 1.4x, so bounds are compared exactly
//      and the pixels within a two-pixel tolerance;
//   9. proportion variants trade leg length for torso length at one figure
//      height, with artwork derived from each bone, one absolute step and one
//      rest ankle height. Each planted leg is solved from its own thigh joint, so
//      the fitted zoom and vertical centre match while the horizontal centre
//      follows the measured silhouette, and the sheets differ only where the
//      proportions do;
//  10. a walk authored on one proportion transfers onto another through an
//      explicit node map, keeps every mapped rotation and documents the
//      translation rule that cannot scale nonuniformly;
//  11. representative native sheets are saved under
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

import { decodePng } from "../image-labels.mjs";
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

/** Sole-to-head-disc figure height every proportion variant holds, in units. */
const FIGURE_HEIGHT = 107;
/** Rest ankle height every proportion variant holds, in units. */
const REST_ANKLE = 2;
/** Head disc offset plus radius above the chest tip, in units. */
const HEAD_TOP = 19;
/** One cell side in pixels for every sheet this file renders. */
const SHEET_CELL = 192;

/** The leg and torso lengths under test; the leg-to-torso ratio spans 3x. */
const RATIOS = [
  { name: "longlegs", torso: 22 },
  { name: "reference", torso: 36 },
  { name: "shortlegs", torso: 50 },
];

/** Rest knee bend and easing shared by every produced clip. */
const EASING = { control1: { x: 0.37, y: 0 }, control2: { x: 0.63, y: 1 } };

const receipt = (label, detail) => console.log(`${label}: ${detail}`);
const clone = (value) => structuredClone(value);

/** Uniformly scale the humanoid rig: the control, not a proportion test.
 *
 * Bone lengths, rest translations, sprite attachments and authored contact
 * points scale together. A skeleton with unscaled sprites is a different rig:
 * the bars stop at reference lengths, so a taller rig shows a seam at every
 * joint and a shorter one paints its shin past its foot. A uniform scale keeps
 * the silhouette and the walk, so the sidecar's per-project camera fit renders
 * all three scales as one sheet; `ratioDoc` below is the variant that changes
 * the shape instead.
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

/** The walk request the proportion comparison uses, in one world scale. */
function ratioWalkRequest() {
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
    torso_bob_units: { x: 0, y: 2 },
    phases: {
      leg_phase_offset_cycles: 0.5,
      arm_phase_offset_cycles: 0.5,
      torso_phase_offset_cycles: 0,
    },
    easing: EASING,
    // One absolute step, bob and lift for every rig: a step scaled per leg
    // would change each sheet's horizontal reach and drag the fitted camera
    // with it, which is the confound this comparison removes.
    stride_units: 10,
    support_fraction: 0.6,
    lift_units: 6,
    weight_shift_units: 0,
    arm_counter_swing: true,
  };
}

/** Find one skeleton node by id. */
function nodeOf(doc, id) {
  return doc.skeleton.nodes.find((node) => node.id === id);
}

/** Build one proportion variant: legs and torso trade length at one height.
 *
 * The three rigs share the figure height from the sole row to the head disc, one
 * rest ankle height and one arm length, so the sidecar's fitted camera lands on
 * the same zoom, centre and pixel scale for all of them. Every sprite is
 * derived from its own bone, so a sheet paints the skeleton that is posed. The
 * ratio under test is the leg length (thigh plus shin) against the torso length
 * (pelvis plus chest).
 */
function ratioDoc({ torso }) {
  const doc = clone(HUMAN);
  const leg = FIGURE_HEIGHT - HEAD_TOP - torso - REST_ANKLE;
  const hip = FIGURE_HEIGHT - HEAD_TOP - torso;
  const pelvis = torso * 0.28;
  const chest = torso * 0.72;
  const thigh = leg * 0.52;
  const shin = leg * 0.48;
  const lengths = {
    pelvis,
    chest,
    head: 16,
    upper_arm_l: 18,
    forearm_l: 16,
    hand_l: 6,
    upper_arm_r: 18,
    forearm_r: 16,
    hand_r: 6,
    thigh_l: thigh,
    shin_l: shin,
    foot_l: 10,
    thigh_r: thigh,
    shin_r: shin,
    foot_r: 10,
  };
  for (const [id, length] of Object.entries(lengths)) nodeOf(doc, id).length = length;

  const place = (id, x, y) => {
    const node = nodeOf(doc, id);
    for (const channel of ["rest", "local"]) {
      node[channel].translation.x = x;
      node[channel].translation.y = y;
    }
  };
  place("pelvis", 0, hip);
  place("chest", pelvis, 0);
  place("head", chest, 0);
  for (const side of ["l", "r"]) {
    const sign = side === "l" ? 1 : -1;
    place(`upper_arm_${side}`, chest * (22 / 26), sign * 6);
    place(`forearm_${side}`, 18, 0);
    place(`hand_${side}`, 16, 0);
    place(`thigh_${side}`, 0, sign * 6);
    place(`shin_${side}`, thigh, 0);
    place(`foot_${side}`, shin, 0);
  }

  const rect = (sizeX, sizeY, offsetX) => ({
    kind: { kind: "rect", size: { x: sizeX, y: sizeY } },
    pivot: { offset: { x: offsetX, y: 0 }, rotation_rad: 0 },
  });
  const disc = (radius, offsetX) => ({
    kind: { kind: "circle", radius },
    pivot: { offset: { x: offsetX, y: 0 }, rotation_rad: 0 },
  });
  const artwork = {
    pelvis_rect: rect(pelvis * 1.6, pelvis * 2, pelvis / 2),
    chest_rect: rect(chest, chest * (22 / 26), chest / 2),
    head_disc: disc(11, 8),
    head_face: rect(5, 7, 17),
    upper_arm_l_bar: rect(18, 7, 9),
    forearm_l_bar: rect(16, 6, 8),
    hand_l_disc: disc(4, 3),
    upper_arm_r_bar: rect(18, 7, 9),
    forearm_r_bar: rect(16, 6, 8),
    hand_r_disc: disc(4, 3),
    thigh_l_bar: rect(thigh, thigh * (9 / 26), thigh / 2),
    shin_l_bar: rect(shin, shin * (8 / 24), shin / 2),
    foot_l_box: rect(12, 5, 6),
    thigh_r_bar: rect(thigh, thigh * (9 / 26), thigh / 2),
    shin_r_bar: rect(shin, shin * (8 / 24), shin / 2),
    foot_r_box: rect(12, 5, 6),
  };
  for (const skin of doc.skins) {
    for (const slot of skin.slots) {
      for (const attachment of slot.attachments) {
        const next = artwork[attachment.id];
        assert.ok(next, `no artwork for ${attachment.id}`);
        attachment.kind = clone(next.kind);
        attachment.pivot = clone(next.pivot);
      }
    }
  }
  for (const point of doc.contact_points) {
    const onFoot = point.node.startsWith("foot");
    // The foot box runs from the ankle forward along its own bone, so a heel
    // and a toe contact sit inside it rather than at the reference offsets.
    point.local.x = onFoot ? (point.id.startsWith("toe") ? 10 : 2) : 3;
    point.local.y = onFoot ? -2 : 0;
  }
  doc.clips = [];
  doc.constraints = [];
  return { doc, leg, torso, hip, thigh, shin, pelvis, chest, ankle: hip - leg };
}

/** One painted attachment: the bone it follows and its bone-local geometry. */
function attachmentParts(doc) {
  const boneOf = new Map(doc.slots.map((slot) => [slot.id, slot.bone]));
  const parts = [];
  for (const skin of doc.skins) {
    for (const slot of skin.slots) {
      const attachment = slot.attachments[0];
      const kind = attachment.kind;
      parts.push({
        slot: slot.slot,
        bone: boneOf.get(slot.slot),
        pivot: { x: attachment.pivot.offset.x, y: attachment.pivot.offset.y },
        rect: kind.kind === "rect" ? { x: kind.size.x, y: kind.size.y } : null,
        radius: kind.kind === "circle" ? kind.radius : null,
      });
    }
  }
  return parts;
}

/** The world corners of one attachment; a disc contributes its bounding box. */
function attachmentCorners(part, world) {
  const local = part.rect
    ? [
        [part.rect.x / 2, part.rect.y / 2],
        [part.rect.x / 2, -part.rect.y / 2],
        [-part.rect.x / 2, -part.rect.y / 2],
        [-part.rect.x / 2, part.rect.y / 2],
      ]
    : [
        [-part.radius, -part.radius],
        [part.radius, -part.radius],
        [part.radius, part.radius],
        [-part.radius, part.radius],
      ];
  return local.map(([localX, localY]) => {
    const x = localX + part.pivot.x;
    const y = localY + part.pivot.y;
    return {
      x: world.m11 * x + world.m12 * y + world.tx,
      y: world.m21 * x + world.m22 * y + world.ty,
    };
  });
}

/** The camera the sidecar fits, from the same corner union and margin.
 *
 * `fitted_camera` in `consumers/native-preview` fits the painted geometry of the
 * requested samples into the cell minus a 16 px margin, so the same union
 * rebuilds the same zoom and centre here and the assertion can name the camera
 * a sheet was drawn with instead of assuming it.
 */
async function fittedCamera(doc, clip, times, cell = SHEET_CELL) {
  const parts = attachmentParts(doc);
  const nodes = doc.skeleton.nodes.map((node) => node.id);
  const min = { x: Infinity, y: Infinity };
  const max = { x: -Infinity, y: -Infinity };
  for (const timeS of times) {
    const sampled = await sampleNodes(clip, timeS, nodes);
    const world = new Map(sampled.map((row) => [row.id, row.world]));
    for (const part of parts) {
      for (const corner of attachmentCorners(part, world.get(part.bone))) {
        min.x = Math.min(min.x, corner.x);
        min.y = Math.min(min.y, corner.y);
        max.x = Math.max(max.x, corner.x);
        max.y = Math.max(max.y, corner.y);
      }
    }
  }
  const margin = 16;
  const width = Math.max(max.x - min.x, 1e-6);
  const height = Math.max(max.y - min.y, 1e-6);
  const zoom = Math.min(
    Math.max(cell - margin, 1) / width,
    Math.max(cell - margin, 1) / height,
  );
  return { center: { x: min.x + width / 2, y: min.y + height / 2 }, zoom, width, height, min, max };
}

/** Decode one sheet and measure the painted box of every cell. */
function measureSheet(png, { cell = SHEET_CELL, columns, frames }) {
  const { width, height, pixels } = decodePng(png);
  assert.equal(width, columns * cell, "the sheet is as wide as its cells");
  assert.equal(height, Math.ceil(frames / columns) * cell, "the sheet is as tall as its rows");
  const boxes = [];
  for (let index = 0; index < frames; index += 1) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let painted = 0;
    for (let y = 0; y < cell; y += 1) {
      for (let x = 0; x < cell; x += 1) {
        const at = ((row * cell + y) * width + column * cell + x) * 4;
        if (pixels[at] + pixels[at + 1] + pixels[at + 2] <= 90) continue;
        painted += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    boxes.push({ minX, minY, maxX, maxY, painted });
  }
  return { width, height, boxes };
}

/** Render one native sheet and measure it; the digest is the sheet identity. */
async function renderSheet(clip, times) {
  const reply = await server.callRaw("animator_native_preview", {
    project: "reference/humanoid",
    clip,
    skin: SKIN,
    times_s: times,
    cell_width: SHEET_CELL,
    cell_height: SHEET_CELL,
    columns: times.length,
  });
  assert.equal(reply.isError, false, JSON.stringify(reply.content?.[0]));
  const image = reply.content.find((part) => part.type === "image");
  assert.ok(image, "the preview returned an image block");
  const png = Buffer.from(image.data, "base64");
  return {
    png,
    digest: createHash("sha256").update(png).digest("hex"),
    measured: measureSheet(png, {
      cell: SHEET_CELL,
      columns: times.length,
      frames: times.length,
    }),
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

  test("uniform scaling is normalized away by the fitted camera", async () => {
    const control = [];
    for (const { name, scale } of SCALES) {
      await openDoc(proportionDoc(scale));
      const generated = await call("animator_generate", {
        kind: "walk_cycle",
        base_revision: 0,
        request: walkRequest(scale),
      });
      assert.equal(generated.ok, true, JSON.stringify(generated));
      const [foot] = await sampleNodes(CLIP, 0.4, ["foot_l"]);
      const camera = await fittedCamera(proportionDoc(scale), CLIP, SHEET_TIMES);
      const sheet = await renderSheet(CLIP, SHEET_TIMES);
      control.push({ name, scale, leg: 50 * scale, footY: foot.world.ty, camera, sheet });
    }

    const [stubby, standard, tall] = control;
    // The three documents, their generated keys and the sampled contacts all
    // differ in units, so the equal pixels below cannot be a reused input.
    assert.ok(Math.abs(tall.leg - stubby.leg * 2) <= 1e-9, "the control rigs span a factor of two");
    assert.ok(tall.footY > stubby.footY * 1.9, "the sampled planted ankle rises with the rig");
    assert.ok(
      tall.camera.zoom < standard.camera.zoom && standard.camera.zoom < stubby.camera.zoom,
      `the fitted zoom falls as the rig grows: ${stubby.camera.zoom} / ${standard.camera.zoom} / ${tall.camera.zoom}`,
    );
    const bounds = (boxes) =>
      boxes.map(({ minX, minY, maxX, maxY }) => ({ minX, minY, maxX, maxY }));
    for (const entry of control) {
      // The fitted camera rescales each rig into the same cell, so the uniform
      // control renders one sheet however different the rigs are. That is the
      // confound the proportion variants below remove. Bounds must match
      // exactly; only the ink threshold on one antialiased pixel may flip,
      // because 1.4x fits the same aspect through a reciprocal at a different
      // floating point scale.
      assert.deepEqual(
        bounds(entry.sheet.measured.boxes),
        bounds(stubby.sheet.measured.boxes),
        `${entry.name}: every painted cell keeps the control bounds`
      );
      for (const [index, box] of entry.sheet.measured.boxes.entries()) {
        const reference = stubby.sheet.measured.boxes[index].painted;
        assert.ok(
          Math.abs(box.painted - reference) <= 1,
          `${entry.name}: cell ${index} paints ${box.painted} px against the control's ${reference}`
        );
      }
      if (entry.name !== stubby.name) {
        const basePixels = decodePng(stubby.sheet.png);
        const sheetPixels = decodePng(entry.sheet.png);
        assert.equal(sheetPixels.width, basePixels.width, `${entry.name}: the sheet keeps the control width`);
        assert.equal(
          sheetPixels.height,
          basePixels.height,
          `${entry.name}: the sheet keeps the control height`
        );
        let different = 0;
        for (let at = 0; at < basePixels.pixels.length; at += 4) {
          if (
            Math.abs(basePixels.pixels[at] - sheetPixels.pixels[at]) > 8 ||
            Math.abs(basePixels.pixels[at + 1] - sheetPixels.pixels[at + 1]) > 8 ||
            Math.abs(basePixels.pixels[at + 2] - sheetPixels.pixels[at + 2]) > 8
          ) {
            different += 1;
          }
        }
        assert.ok(
          different <= 2,
          `${entry.name}: ${different} pixels differ from the uniform control`
        );
      }
    }
    receipt(
      "uniform control",
      `one sheet ${control[0].sheet.digest.slice(0, 12)} for legs ${control
        .map((entry) => entry.leg.toFixed(0))
        .join("/")} at zoom ${control.map((entry) => entry.camera.zoom.toFixed(3)).join("/")}`,
    );
  });

  test("proportion variants keep one zoom and differ in measured ratio", async () => {
    const rigs = [];
    for (const spec of RATIOS) {
      const built = ratioDoc(spec);
      const doc = built.doc;

      // Matching artwork: every bar spans its own bone, the knee and ankle
      // chains meet, and every contact sits on its own sprite.
      const boneOf = new Map(doc.slots.map((slot) => [slot.id, slot.bone]));
      const span = new Map();
      for (const skin of doc.skins) {
        for (const slot of skin.slots) {
          const attachment = slot.attachments[0];
          const along =
            attachment.kind.kind === "rect"
              ? attachment.kind.size.x
              : attachment.kind.radius * 2;
          span.set(boneOf.get(slot.slot), {
            start: attachment.pivot.offset.x - along / 2,
            end: attachment.pivot.offset.x + along / 2,
            along,
          });
        }
      }
      for (const id of ["thigh_l", "thigh_r", "shin_l", "shin_r", "upper_arm_l", "upper_arm_r"]) {
        assert.ok(
          Math.abs(span.get(id).along - nodeOf(doc, id).length) <= 1e-9,
          `${spec.name}/${id}: the bar is as long as its bone`,
        );
      }
      for (const side of ["l", "r"]) {
        assert.ok(
          Math.abs(span.get(`thigh_${side}`).end - built.thigh) <= 1e-9,
          `${spec.name}: the thigh bar ends at the knee`,
        );
        assert.ok(
          span.get(`shin_${side}`).start <= span.get(`thigh_${side}`).end + 1e-9,
          `${spec.name}: the shin bar starts at the knee`,
        );
        assert.ok(
          span.get(`foot_${side}`).start <= span.get(`shin_${side}`).end + 1e-9,
          `${spec.name}: the foot box starts at the ankle`,
        );
      }
      for (const point of doc.contact_points) {
        const sprite = span.get(point.node);
        assert.ok(
          sprite && point.local.x >= sprite.start - 1e-9 && point.local.x <= sprite.end + 1e-9,
          `${spec.name}/${point.id}: the authored contact stays on its sprite`,
        );
      }
      // One figure height and one rest ankle height hold the fitted camera.
      assert.ok(
        Math.abs(built.ankle - REST_ANKLE) <= 1e-9,
        `${spec.name}: the rest ankle stays at ${REST_ANKLE}, got ${built.ankle}`,
      );
      assert.ok(
        Math.abs(built.hip + built.pelvis + built.chest + HEAD_TOP - FIGURE_HEIGHT) <= 1e-9,
        `${spec.name}: the figure height stays at ${FIGURE_HEIGHT}`,
      );

      await openDoc(doc);
      const generated = await call("animator_generate", {
        kind: "walk_cycle",
        base_revision: 0,
        request: ratioWalkRequest(),
      });
      assert.equal(generated.ok, true, JSON.stringify(generated));
      assert.equal(generated.feedback.length, 0);

      const catalogue = await call("animator_motion", { operation: "catalogue" });
      assert.equal(catalogue.ok, true, JSON.stringify(catalogue));
      assert.deepEqual(catalogue.rig.missing, [], `${spec.name}: every role resolves`);
      const legUnits = catalogue.rig.proportions.leg;
      const torsoUnits =
        catalogue.rig.proportions.body_height - catalogue.rig.proportions.pelvis_rest_y;
      assert.ok(
        Math.abs(legUnits - built.leg) <= 1e-9,
        `${spec.name}: the catalogue measures the leg at ${legUnits}, the rig authors ${built.leg}`,
      );

      const rows = [];
      for (let index = 0; index <= 64; index += 1) {
        const timeS = index / 64;
        const sampled = await sampleNodes(CLIP, timeS, ["foot_l", "foot_r"]);
        rows.push({
          time_s: timeS,
          foot_l: sampled.find((node) => node.id === "foot_l").world.ty,
          foot_r: sampled.find((node) => node.id === "foot_r").world.ty,
        });
      }
      const lowest = rows.map((row) => Math.min(row.foot_l, row.foot_r));
      const cycleLow = Math.min(...lowest);
      rows.forEach((row, index) => {
        assert.ok(
          lowest[index] - cycleLow <= built.leg * 0.05,
          `${spec.name}: both feet leave the ground at ${row.time_s.toFixed(3)} s`,
        );
      });
      assert.ok(
        Math.abs(rows[0].foot_l - rows[0].foot_r) >= ratioWalkRequest().lift_units * 0.5,
        `${spec.name}: the legs start out of phase, gap ${Math.abs(rows[0].foot_l - rows[0].foot_r)}`,
      );
      assert.ok(
        Math.abs(cycleLow - REST_ANKLE) <= built.leg * 0.05,
        `${spec.name}: the planted ankle returns to its rest height, lowest ${cycleLow.toFixed(3)}`,
      );

      const camera = await fittedCamera(doc, CLIP, SHEET_TIMES);
      const sheet = await renderSheet(CLIP, SHEET_TIMES);
      rigs.push({
        name: spec.name,
        leg: legUnits,
        torso: torsoUnits,
        ratio: legUnits / torsoUnits,
        camera,
        sheet,
        contactIds: (await call("animator_inspect", { mode: "contact_points", clip: CLIP, time_s: 0.5 }))
          .points.map((point) => point.id)
          .sort(),
      });
    }

    // The measured ratio is genuinely different, not a resized copy.
    for (let index = 0; index < rigs.length; index += 1) {
      for (let other = index + 1; other < rigs.length; other += 1) {
        const factor = rigs[index].ratio / rigs[other].ratio;
        assert.ok(
          factor > 1.5 || factor < 1 / 1.5,
          `${rigs[index].name}/${rigs[other].name}: measured ratios ${rigs[index].ratio.toFixed(
            3,
          )} and ${rigs[other].ratio.toFixed(3)} differ by 1.5x`,
        );
      }
    }

    // One fit across the three rigs: the same zoom and vertical centre, so a
    // pixel difference is a proportion difference and nothing else. The
    // horizontal centre follows each measured silhouette, because each planted
    // leg is solved from its own thigh joint and the horizontal extreme is the
    // scaled thigh bar and foot box.
    const reference = rigs.find((rig) => rig.name === "reference");
    assert.ok(reference, "the reference proportion is part of the set");
    const rows = rigs.map((rig) => [
      Math.min(...rig.sheet.measured.boxes.map((box) => box.minY)),
      Math.max(...rig.sheet.measured.boxes.map((box) => box.maxY)),
    ]);
    for (const [index, rig] of rigs.entries()) {
      assert.ok(
        Math.abs(rig.camera.zoom - reference.camera.zoom) <= reference.camera.zoom * 0.002,
        `${rig.name}: the fitted zoom stays at ${reference.camera.zoom.toFixed(6)}, got ${rig.camera.zoom.toFixed(6)}`,
      );
      const inkLeft = Math.min(...rig.sheet.measured.boxes.map((box) => box.minX));
      const inkRight = Math.max(...rig.sheet.measured.boxes.map((box) => box.maxX));
      // Measured: the painted ink union of every measured rig centres on 95.5 px
      // of the 192 px cell, so one pixel covers the antialias crop.
      assert.ok(
        Math.abs((inkLeft + inkRight) / 2 - SHEET_CELL / 2) <= 1,
        `${rig.name}: the fitted camera centres the painted ink at ${(
          (inkLeft + inkRight) /
          2
        ).toFixed(1)} px of ${SHEET_CELL}`
      );
      assert.ok(
        Math.abs(rig.camera.center.y - reference.camera.center.y) <= 0.25,
        `${rig.name}: the fitted centre y stays at ${reference.camera.center.y.toFixed(3)}`,
      );
      assert.deepEqual(rows[index], rows[0], `${rig.name}: the painted sheet starts on the same row`);
      assert.deepEqual(
        rig.contactIds,
        ["heel_l", "heel_r", "palm_l", "palm_r", "toe_l", "toe_r"],
        `${rig.name}: the authored contacts survive the walk`,
      );
    }

    // ... and the sheets are distinguishable, which the uniform control is not.
    const digests = new Set(rigs.map((rig) => rig.sheet.digest));
    assert.equal(digests.size, rigs.length, "every proportion renders a different sheet");
    receipt(
      "proportions",
      rigs
        .map(
          (rig) =>
            `${rig.name} leg ${rig.leg.toFixed(2)} / torso ${rig.torso.toFixed(2)} = ${rig.ratio.toFixed(
              3,
            )}, rows ${rows[rigs.indexOf(rig)][0]}-${rows[rigs.indexOf(rig)][1]}, ${rig.sheet.measured.boxes[0].painted} px painted`,
        )
        .join("; "),
    );
  });

  test("a nonuniform transfer maps explicitly and keeps rotations", async () => {
    const sourceRig = ratioDoc(RATIOS.find((entry) => entry.name === "reference"));
    const targetRig = ratioDoc(RATIOS.find((entry) => entry.name === "longlegs"));
    const joints = sourceRig.doc.skeleton.nodes.map((node) => node.id);
    const times = [0, 0.25, 0.5, 0.75, 1];

    await openDoc(sourceRig.doc);
    const walk = await call("animator_generate", {
      kind: "walk_cycle",
      base_revision: 0,
      request: ratioWalkRequest(),
    });
    assert.equal(walk.ok, true, JSON.stringify(walk));
    const saved = await call("animator_motion_library", {
      action: "save",
      base_revision: 1,
      label: "Proportion walk",
      clip: CLIP,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const entry = saved.entry;

    const source = [];
    for (const timeS of times) source.push(await sampleNodes(CLIP, timeS, joints));

    await openDoc(targetRig.doc);
    const nodeMap = Object.fromEntries(
      targetRig.doc.skeleton.nodes.map((node) => [node.id, node.id]),
    );
    const applied = await call("animator_motion_library", {
      action: "apply",
      base_revision: 0,
      id: entry.id,
      updated_at: entry.updated_at,
      target_clip: "rt_walk",
      target_stack: "suppress",
      bake_fps: 30,
      node_map: nodeMap,
    });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.unmatched.length, 0, "the explicit map covers every joint");
    assert.equal(applied.mapped, joints.length);

    let movedTranslation = false;
    for (const [index, timeS] of times.entries()) {
      const target = await sampleNodes("rt_walk", timeS, joints);
      const targetRows = new Map(target.map((row) => [row.id, row]));
      for (const sourceRow of source[index]) {
        assert.ok(
          Math.abs(sourceRow.local.rotation_rad - targetRows.get(sourceRow.id).local.rotation_rad) <=
            1e-6,
          `${sourceRow.id} at ${timeS} s keeps the source rotation`,
        );
        const targetNode = nodeOf(targetRig.doc, sourceRow.id);
        const sourceNode = nodeOf(sourceRig.doc, sourceRow.id);
        const delta = {
          x: sourceRow.local.translation.x - sourceNode.rest.translation.x,
          y: sourceRow.local.translation.y - sourceNode.rest.translation.y,
        };
        if (Math.hypot(delta.x, delta.y) > 1e-6) movedTranslation = true;
        const targetRow = targetRows.get(sourceRow.id);
        // The documented rule is `target_rest + (source_key - source_rest)`: a
        // nonuniform rig cannot scale the animated delta, so the offset is the
        // target's own rest and the delta keeps the source units.
        assert.ok(
          Math.abs(targetRow.local.translation.x - (targetNode.rest.translation.x + delta.x)) <=
            1e-6 &&
            Math.abs(targetRow.local.translation.y - (targetNode.rest.translation.y + delta.y)) <=
              1e-6,
          `${sourceRow.id} at ${timeS} s keeps the target rest plus the unscaled delta`,
        );
      }
    }
    assert.ok(movedTranslation, "the source keys a translation, so the rule is exercised");

    const contacts = await call("animator_inspect", {
      mode: "contact_points",
      clip: "rt_walk",
      time_s: 0.5,
    });
    assert.equal(contacts.ok, true, JSON.stringify(contacts));
    assert.deepEqual(
      contacts.points.map((point) => point.id).sort(),
      ["heel_l", "heel_r", "palm_l", "palm_r", "toe_l", "toe_r"],
      "the target keeps its own authored contacts",
    );
    receipt(
      "nonuniform retarget",
      `mapped ${applied.mapped} joints from leg ${sourceRig.leg.toFixed(0)}/torso ${sourceRig.torso} onto leg ${targetRig.leg.toFixed(0)}/torso ${targetRig.torso}`,
    );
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

    // The proportion rigs share one zoom, so their cells are comparable at one
    // pixel scale even though their limb-to-torso ratios differ.
    const proportions = [];
    for (const spec of RATIOS) {
      const built = ratioDoc(spec);
      await openDoc(built.doc);
      const walk = await call("animator_generate", {
        kind: "walk_cycle",
        base_revision: 0,
        request: ratioWalkRequest(),
      });
      assert.equal(walk.ok, true, JSON.stringify(walk));
      const entry = await capture(`proportion-${spec.name}`, CLIP, SHEET_TIMES);
      const catalogue = await call("animator_motion", { operation: "catalogue" });
      assert.equal(catalogue.ok, true, JSON.stringify(catalogue));
      const legUnits = catalogue.rig.proportions.leg;
      const torsoUnits =
        catalogue.rig.proportions.body_height - catalogue.rig.proportions.pelvis_rest_y;
      const camera = await fittedCamera(built.doc, CLIP, SHEET_TIMES);
      const measured = measureSheet(await readFile(entry.path), {
        cell: SHEET_CELL,
        columns: SHEET_TIMES.length,
        frames: SHEET_TIMES.length,
      });
      proportions.push({
        name: spec.name,
        leg_units: legUnits,
        torso_units: torsoUnits,
        ratio: legUnits / torsoUnits,
        rest_ankle_units: built.ankle,
        figure_height_units: built.hip + built.pelvis + built.chest + HEAD_TOP,
        camera: {
          center: camera.center,
          zoom: camera.zoom,
          width: camera.width,
          height: camera.height,
        },
        cells: measured.boxes.map((box) => [box.minX, box.minY, box.maxX, box.maxY, box.painted]),
        path: entry.path,
        sha256: entry.sha256,
      });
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
      format: 2,
      generated_at: new Date().toISOString(),
      tool: "animator_native_preview over standalone stdio MCP",
      sheet_times: SHEET_TIMES,
      cell: SHEET_CELL,
      sheets: entries,
      // Measured, not assumed: the fitted camera and the painted box of every
      // cell, so a reviewer can compare rig units with sheet pixels. The three
      // proportion rigs share one zoom and centre their own measured silhouette,
      // so their sheets differ only where the proportions do.
      proportions,
    };
    await writeFile(join(OUT_DIR, "index.json"), `${JSON.stringify(index, null, 2)}\n`);
    for (const sheet of entries) {
      receipt("sheet", `${sheet.path} (${sheet.clip}, ${sheet.bytes} B, sha256 ${sheet.sha256.slice(0, 12)})`);
    }
    assert.equal(entries.length, 7);
  });
});
