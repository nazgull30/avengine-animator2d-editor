// Author the humanoid reference rig through the standalone MCP tool layer.
//
//   node reference/humanoid/author.mjs
//
// The skeleton, slots, skin and artwork are structural data declared below. The
// contact points and the role annotations that let parametric motion resolve
// this rig are written through the real MCP stdio server (`animator_open`,
// `animator_apply`, `animator_patch`, `animator_export`), so the committed
// document is the result of the same editing surface an agent uses.
//
// The rig holds no clip: parametric motion, not a fixed catalogue, supplies the
// animation. Re-run this script only when the skeleton, the artwork or the
// annotated roles change.

import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { openMcpServer } from "../../animator/mcp/tests/stdio-client.mjs";

const OUT_DIR = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(OUT_DIR, "animator.ron");

const HALF_PI = Math.PI / 2;
const PI = Math.PI;

const node = (id, parent, translation, rotation_rad, length) => ({
  id,
  name: id,
  parent,
  rest: { translation, rotation_rad, scale: { x: 1, y: 1 } },
  local: { translation, rotation_rad, scale: { x: 1, y: 1 } },
  length,
});

const THIGH = 26;
const SHIN = 24;
const HIP_Y = 52;

const nodes = [
  node("root", null, { x: 0, y: 0 }, 0, null),
  node("pelvis", "root", { x: 0, y: HIP_Y }, HALF_PI, 10),
  node("chest", "pelvis", { x: 10, y: 0 }, 0, 26),
  node("head", "chest", { x: 26, y: 0 }, 0, 16),
  node("upper_arm_l", "chest", { x: 22, y: 8 }, -PI, 18),
  node("forearm_l", "upper_arm_l", { x: 18, y: 0 }, 0, 16),
  node("hand_l", "forearm_l", { x: 16, y: 0 }, 0, 6),
  node("upper_arm_r", "chest", { x: 22, y: -8 }, -PI, 18),
  node("forearm_r", "upper_arm_r", { x: 18, y: 0 }, 0, 16),
  node("hand_r", "forearm_r", { x: 16, y: 0 }, 0, 6),
  node("thigh_l", "pelvis", { x: 0, y: 6 }, -PI, THIGH),
  node("shin_l", "thigh_l", { x: THIGH, y: 0 }, 0, SHIN),
  node("foot_l", "shin_l", { x: SHIN, y: 0 }, HALF_PI, 10),
  node("thigh_r", "pelvis", { x: 0, y: -6 }, -PI, THIGH),
  node("shin_r", "thigh_r", { x: THIGH, y: 0 }, 0, SHIN),
  node("foot_r", "shin_r", { x: SHIN, y: 0 }, HALF_PI, 10),
];

const rect = (id, name, size, offset) => ({
  id,
  name,
  pivot: { offset, rotation_rad: 0 },
  kind: { kind: "rect", size },
});
const circle = (id, name, radius, offset) => ({
  id,
  name,
  pivot: { offset, rotation_rad: 0 },
  kind: { kind: "circle", radius },
});

const parts = [
  ["pelvis", rect("pelvis_rect", "Pelvis", { x: 16, y: 20 }, { x: 5, y: 0 })],
  ["chest", rect("chest_rect", "Chest", { x: 26, y: 22 }, { x: 13, y: 0 })],
  ["head", circle("head_disc", "Head", 11, { x: 8, y: 0 })],
  ["upper_arm_l", rect("upper_arm_l_bar", "Upper Arm L", { x: 18, y: 7 }, { x: 9, y: 0 })],
  ["forearm_l", rect("forearm_l_bar", "Forearm L", { x: 16, y: 6 }, { x: 8, y: 0 })],
  ["hand_l", circle("hand_l_disc", "Hand L", 4, { x: 3, y: 0 })],
  ["upper_arm_r", rect("upper_arm_r_bar", "Upper Arm R", { x: 18, y: 7 }, { x: 9, y: 0 })],
  ["forearm_r", rect("forearm_r_bar", "Forearm R", { x: 16, y: 6 }, { x: 8, y: 0 })],
  ["hand_r", circle("hand_r_disc", "Hand R", 4, { x: 3, y: 0 })],
  ["thigh_l", rect("thigh_l_bar", "Thigh L", { x: 26, y: 9 }, { x: 13, y: 0 })],
  ["shin_l", rect("shin_l_bar", "Shin L", { x: 24, y: 8 }, { x: 12, y: 0 })],
  ["foot_l", rect("foot_l_box", "Foot L", { x: 12, y: 5 }, { x: 5, y: 0 })],
  ["thigh_r", rect("thigh_r_bar", "Thigh R", { x: 26, y: 9 }, { x: 13, y: 0 })],
  ["shin_r", rect("shin_r_bar", "Shin R", { x: 24, y: 8 }, { x: 12, y: 0 })],
  ["foot_r", rect("foot_r_box", "Foot R", { x: 12, y: 5 }, { x: 5, y: 0 })],
];

const slots = parts.map(([bone], index) => ({
  id: `${bone}_slot`,
  name: bone,
  bone,
  layer: "body",
  default_attachment: parts[index][1].id,
  draw_order: index,
}));

const document = {
  schema_version: 2,
  name: "Humanoid Reference Rig",
  units: { pixels_per_unit: 1 },
  skeleton: { nodes },
  slots,
  skins: [
    {
      id: "humanoid",
      name: "Humanoid",
      slots: parts.map(([, attachment], index) => ({
        slot: slots[index].id,
        attachments: [attachment],
      })),
    },
  ],
  default_skin: "humanoid",
  constraints: [],
  layers: [{ id: "body", name: "Body", visible: true, locked: false, mask: null }],
  masks: [],
  clips: [],
};

// Contact points a retarget may resolve without reading the artwork.
const contactPoints = [
  { id: "heel_l", name: "Heel L", node: "foot_l", kind: "support", local: { x: 0, y: -2 } },
  { id: "toe_l", name: "Toe L", node: "foot_l", kind: "contact", local: { x: 10, y: -2 } },
  { id: "heel_r", name: "Heel R", node: "foot_r", kind: "support", local: { x: 0, y: -2 } },
  { id: "toe_r", name: "Toe R", node: "foot_r", kind: "contact", local: { x: 10, y: -2 } },
  { id: "palm_l", name: "Palm L", node: "hand_l", kind: "contact", local: { x: 3, y: 0 } },
  { id: "palm_r", name: "Palm R", node: "hand_r", kind: "contact", local: { x: 3, y: 0 } },
];

// Semantic roles parametric motion resolves first, before any name heuristic.
const roles = {
  root: ["root"],
  pelvis: ["pelvis"],
  chest: ["chest"],
  head: ["head"],
  hand_l: ["hand_l"],
  hand_r: ["hand_r"],
  foot_l: ["foot_l"],
  foot_r: ["foot_r"],
  support: ["foot_l", "foot_r"],
};

const annotations = [
  { op: "set_annotation", target: { kind: "skin", id: "humanoid" }, roles: ["character"], tags: ["rig"] },
  ...Object.entries(roles).flatMap(([role, ids]) =>
    ids.map((id) => ({
      op: "set_annotation",
      target: { kind: "node", id },
      roles: [role],
      tags: ["humanoid"],
    })),
  ),
];

const server = await openMcpServer();
try {
  const opened = await server.call("animator_open", { content: JSON.stringify(document) });
  if (!opened.ok) throw new Error(`animator_open failed: ${JSON.stringify(opened)}`);
  let revision = opened.revision;

  for (const point of contactPoints) {
    const applied = await server.call("animator_apply", {
      base_revision: revision,
      command: {
        type: "set_contact_point",
        id: point.id,
        name: point.name,
        node: point.node,
        kind: point.kind,
        local: point.local,
      },
    });
    if (!applied.ok) throw new Error(`set_contact_point ${point.id} failed: ${JSON.stringify(applied)}`);
    revision = applied.revision;
  }

  const annotated = await server.call("animator_patch", { base_revision: revision, operations: annotations });
  if (!annotated.ok) throw new Error(`annotation patch failed: ${JSON.stringify(annotated)}`);

  const exported = await server.call("animator_export", {});
  if (!exported.ok) throw new Error(`animator_export failed: ${JSON.stringify(exported)}`);
  await writeFile(OUT_PATH, exported.document, "utf8");

  const summary = await server.call("animator_inspect", {});
  console.log(
    `wrote ${OUT_PATH}: revision ${annotated.revision}, ${summary.summary.node_count} nodes, ` +
      `${contactPoints.length} contact points, ${annotations.length} annotations`,
  );
} finally {
  await server.close();
}
