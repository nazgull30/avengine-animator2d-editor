// Standalone walk-cycle sheets over the real native preview sidecar.
//
// The composed planted gait is rendered through `animator_storyboard` and
// `animator_native_preview` with no browser and no editor connection. Each
// proportion gets one labelled sheet, and every claim is a decoded-PNG or
// sampled-motion measurement written under `runs/walk-gait-native/`:
//
//   1. framing: every cell paints the whole figure, the head and planted foot
//      keep a positive margin on all four sides, and no cell is clipped;
//   2. a shared camera: the same times rendered in another column layout
//      reproduce pixel-identical cells, so one cycle is one camera and one
//      scale, and the planted foot keeps one pixel row across the cycle;
//   3. contact-derived phases: dense sampling reports each foot's stance and
//      the double-support windows, so the labels name the phase the rig is
//      actually in (t = 0.8 s is double support, not mid-swing);
//   4. straight hip-mounted arms hang below the torso at t = 0.5 s: both arm
//      chains keep the rest elbow angle, so each wrist sits below the torso
//      base among the legs instead of over the torso artwork, and the sheet
//      reports the measured wrist offsets rather than leaving a reader to
//      guess whether an arm is missing.
//
//   node --test animator/mcp/tests/standalone-walk-sheets.mjs
//
// The sidecar is not built here; without it the run reports that gap.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { decodePng } from "../../editor/tests/png-metrics.mjs";
import { resolveSidecar } from "../native-preview-discovery.mjs";
import { composeNativePreview } from "../native-preview.mjs";
import { createStandalone } from "../standalone.mjs";
import { composeStoryboard, STORYBOARD_TOOL } from "../storyboard.mjs";
import { composeTargets } from "../server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const captureDir = join(root, "runs/walk-gait-native");

const discovered = await resolveSidecar();
if (!discovered.ok) {
  console.log(`skip: ${discovered.message}`);
  console.log(
    'build it with: CARGO_TARGET_DIR="$PWD/runs/target" cargo build --offline ' +
      "--manifest-path consumers/native-preview/Cargo.toml",
  );
  process.exit(0);
}

const DOWN = -Math.PI / 2;
const KNEE = 0.35;
const SKIN = "default";
const CLIP = "walk";
const EASING = { control1: { x: 0.37, y: 0 }, control2: { x: 0.63, y: 1 } };
const STYLE = {
  legSwingRad: 0.4,
  armSwingRad: 0.3,
  strideRatio: 1 / 3,
  liftRatio: 0.21,
  supportFraction: 0.6,
  weightShiftRatio: 0.05,
};
const PROPORTIONS = [
  { name: "standard", l1: 1.4, l2: 1.0, a1: 1.0, a2: 0.8, height: 3.0, halfWidth: 0.4 },
  { name: "tall", l1: 2.1, l2: 1.5, a1: 1.5, a2: 1.2, height: 4.5, halfWidth: 0.5 },
  { name: "stubby", l1: 1.0, l2: 0.7, a1: 0.7, a2: 0.5, height: 2.2, halfWidth: 0.3 },
];
const TIMES = [0, 0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99, 1];
const COLUMNS = 3;
const CELL = 180;
const BUDGET = { max_pixels: 3_145_728, max_bytes: 4_718_592 };

const legLength = (p) => p.l1 + p.l2;
const strideUnits = (p) => STYLE.strideRatio * legLength(p);
const liftUnits = (p) => STYLE.liftRatio * legLength(p);
const weightShiftUnits = (p) => STYLE.weightShiftRatio * legLength(p);
const ankleY = (p) => p.height - legLength(p) * Math.cos(KNEE);

const node = (id, parent, translation, rotation, length) => ({
  id,
  name: id,
  parent,
  rest: { translation, rotation_rad: rotation, scale: { x: 1, y: 1 } },
  local: { translation, rotation_rad: rotation, scale: { x: 1, y: 1 } },
  length,
});
const limb = (bone, length, width, offset = length / 2) => ({
  bone,
  offset: { x: offset, y: 0 },
  rotation: 0,
  size: { x: length, y: width },
});
/**
 * A proportion biped with rectangular artwork. The arms are listed after the
 * torso so a tinted or textured skin keeps them in front of the body; the flat
 * fixture colour still gives the whole figure one silhouette colour.
 */
const rigDocument = (p) => {
  const parts = [
    limb("thigh_l", p.l1, 0.18),
    limb("shin_l", p.l2, 0.15),
    limb("foot_l", 0.3, 0.12),
    limb("thigh_r", p.l1, 0.18),
    limb("shin_r", p.l2, 0.15),
    limb("foot_r", 0.3, 0.12),
    { bone: "hip", offset: { x: 0, y: 0 }, rotation: 0, size: { x: p.halfWidth * 2, y: 0.3 } },
    { bone: "torso", offset: { x: 0, y: p.height / 4 }, rotation: 0, size: { x: 0.4, y: p.height / 2 } },
    { bone: "torso", offset: { x: 0, y: p.height / 2 + 0.25 }, rotation: 0, size: { x: 0.5, y: 0.5 } },
    limb("arm_l", p.a1, 0.12),
    limb("fore_l", p.a2, 0.1),
    limb("arm_r", p.a1, 0.12),
    limb("fore_r", p.a2, 0.1),
  ];
  return {
    schema_version: 2,
    name: `Gait ${p.name}`,
    units: { pixels_per_unit: 1 },
    skeleton: {
      nodes: [
        node("root", null, { x: 0, y: 0 }, 0, null),
        node("hip", "root", { x: 0, y: p.height }, 0, null),
        node("thigh_l", "hip", { x: -p.halfWidth, y: 0 }, DOWN + KNEE, p.l1),
        node("shin_l", "thigh_l", { x: p.l1, y: 0 }, -2 * KNEE, p.l2),
        node("foot_l", "shin_l", { x: p.l2, y: 0 }, 2 * KNEE, 0.3),
        node("thigh_r", "hip", { x: p.halfWidth, y: 0 }, DOWN + KNEE, p.l1),
        node("shin_r", "thigh_r", { x: p.l1, y: 0 }, -2 * KNEE, p.l2),
        node("foot_r", "shin_r", { x: p.l2, y: 0 }, 2 * KNEE, 0.3),
        node("arm_l", "hip", { x: -p.halfWidth, y: 0 }, DOWN, p.a1),
        node("fore_l", "arm_l", { x: p.a1, y: 0 }, 0, p.a2),
        node("arm_r", "hip", { x: p.halfWidth, y: 0 }, DOWN, p.a1),
        node("fore_r", "arm_r", { x: p.a1, y: 0 }, 0, p.a2),
        node("torso", "hip", { x: 0, y: 0 }, 0, p.height / 2),
      ],
    },
    slots: parts.map((part, index) => ({
      id: `slot.${index}`,
      name: part.bone,
      bone: part.bone,
      layer: "body",
      default_attachment: `att.${index}`,
      draw_order: index,
    })),
    skins: [
      {
        id: SKIN,
        name: "Default",
        slots: parts.map((part, index) => ({
          slot: `slot.${index}`,
          attachments: [
            {
              id: `att.${index}`,
              name: part.bone,
              pivot: { offset: part.offset, rotation_rad: part.rotation },
              kind: { kind: "rect", size: part.size },
            },
          ],
        })),
      },
    ],
    default_skin: SKIN,
    constraints: [],
    layers: [{ id: "body", name: "Body", visible: true, locked: false, mask: null }],
    masks: [],
    clips: [],
    poses: [],
  };
};
const walkRequest = (p) => ({
  clip: CLIP,
  name: CLIP,
  bindings: {
    left_leg: "thigh_l",
    right_leg: "thigh_r",
    left_arm: "arm_l",
    right_arm: "arm_r",
    torso: "torso",
  },
  duration_s: 1,
  leg_swing_rad: STYLE.legSwingRad,
  arm_swing_rad: STYLE.armSwingRad,
  torso_bob_units: { x: 0, y: 0.05 },
  phases: {
    leg_phase_offset_cycles: 0.5,
    arm_phase_offset_cycles: 0.5,
    torso_phase_offset_cycles: 0,
  },
  easing: EASING,
  stride_units: strideUnits(p),
  support_fraction: STYLE.supportFraction,
  lift_units: liftUnits(p),
  weight_shift_units: weightShiftUnits(p),
  arm_counter_swing: true,
});

const bodyOf = (result) => JSON.parse(result.content[0].text);
const imageOf = (result) => result.content.find((item) => item?.type === "image");
const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return bodyOf(result);
};
const digest = (buffer) => createHash("sha256").update(buffer).digest("hex").slice(0, 16);

/** Artwork bounds of one row-major cell, caption band excluded. */
function contentOf(image, layout, index) {
  const column = index % layout.columns;
  const row = Math.floor(index / layout.columns);
  const band = layout.caption_height ?? 0;
  let minX = layout.cell_width;
  let minY = layout.cell_height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < layout.cell_height; y += 1) {
    for (let x = 0; x < layout.cell_width; x += 1) {
      const at = ((row * (layout.cell_height + band) + y) * image.width + column * layout.cell_width + x) * 4;
      if (image.pixels[at] + image.pixels[at + 1] + image.pixels[at + 2] < 90) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return maxX < 0
    ? null
    : {
        left: minX,
        top: minY,
        right: layout.cell_width - 1 - maxX,
        bottom: layout.cell_height - 1 - maxY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
      };
}

/** One artwork cell as raw RGBA, so layouts can be compared pixel for pixel. */
function cellPixels(image, layout, index) {
  const column = index % layout.columns;
  const row = Math.floor(index / layout.columns);
  const band = layout.caption_height ?? 0;
  const out = Buffer.alloc(layout.cell_width * layout.cell_height * 4);
  for (let y = 0; y < layout.cell_height; y += 1) {
    const from = ((row * (layout.cell_height + band) + y) * image.width + column * layout.cell_width) * 4;
    image.pixels.copy(out, y * layout.cell_width * 4, from, from + layout.cell_width * 4);
  }
  return out;
}

// One wrist point in world space: the fore bone's local [a2, 0] through its
// world matrix. `world.fore_l.tx` alone is the elbow, not the wrist.
const wristOf = (matrix, length) => ({
  x: matrix.m11 * length + matrix.tx,
  y: matrix.m12 * length + matrix.ty,
});

const rows = [];

/** Dense contact scan: which foot is planted over one cycle, as windows. */
const CONTACT_EPS = 5e-3;
async function contactWindows(store, p) {
  const plantY = ankleY(p);
  const samples = 200;
  const windows = [];
  const maxDeviation = { left: 0, right: 0 };
  const grid = [];
  let current = null;
  for (let index = 0; index <= samples; index += 1) {
    const time = index / samples;
    const body = envelopeOf(
      await store.call("animator_sample", {
        clip: CLIP,
        skin: SKIN,
        time_s: time,
        nodes: ["foot_l", "foot_r"],
      }),
    );
    const world = Object.fromEntries(body.sample.nodes.map((entry) => [entry.id, entry.world]));
    const deviation = (id) => Math.abs(world[id].ty - plantY);
    const left = deviation("foot_l") < CONTACT_EPS;
    const right = deviation("foot_r") < CONTACT_EPS;
    grid.push({ time, left, right, leftDeviation: deviation("foot_l"), rightDeviation: deviation("foot_r") });
    const kind = left && right ? "double" : left ? "left" : right ? "right" : "swing";
    if (current === null || current.kind !== kind) {
      if (current !== null) windows.push({ ...current, end_s: Number(time.toFixed(3)) });
      current = { kind, start_s: Number(time.toFixed(3)) };
    }
  }
  windows.push({ ...current, end_s: 1 });
  // Dense stance metric: how far a planted foot leaves the ground between
  // baked keys. Only interior samples count, so a heel strike or toe-off
  // transition is not mistaken for stance wobble.
  for (let index = 1; index < grid.length - 1; index += 1) {
    const previous = grid[index - 1];
    const sample = grid[index];
    const next = grid[index + 1];
    if (previous.left && sample.left && next.left) {
      maxDeviation.left = Math.max(maxDeviation.left, sample.leftDeviation);
    }
    if (previous.right && sample.right && next.right) {
      maxDeviation.right = Math.max(maxDeviation.right, sample.rightDeviation);
    }
  }
  return { windows, maxDeviation };
}

const phaseAt = (windows, time) => {
  const wrapped = time >= 1 ? time % 1 : time;
  return windows.find((window) => wrapped >= window.start_s && wrapped < window.end_s)?.kind ?? "swing";
};

describe("standalone walk-cycle sheets over the native preview", () => {
  let store;
  let board;

  before(async () => {
    store = composeTargets(await createStandalone());
    const owner = composeNativePreview(store, {
      mode: "standalone",
      env: {
        AVENGINE_ANIMATOR_NATIVE_PREVIEW: discovered.binary,
        AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: root,
      },
    });
    board = composeStoryboard(owner, { mode: "standalone" });
    await mkdir(captureDir, { recursive: true });
  });

  after(async () => {
    const header =
      "proportion   legLen   stride   double support                 min margins l/t/r/b   sheet";
    const table = rows.map(
      (row) =>
        `${row.name.padEnd(12)} ${row.leg.toFixed(2)}    ${row.stride.toFixed(3)}    ` +
        `${row.doubleSupport.padEnd(30)} ${`${row.margins.left}/${row.margins.top}/${row.margins.right}/${row.margins.bottom}`.padEnd(21)} ${row.file}`,
    );
    console.log([header, ...table].join("\n"));
    if (rows.length > 0) {
      const lines = [
        "# Native composed walk-cycle sheets (images on disk, text metrics only)",
        "",
        "One `animator_storyboard` sheet per proportion, rendered by",
        "`animator_native_preview` through the standalone MCP surface with no",
        "browser. Every cell keeps the whole figure, including both feet, inside",
        "one shared camera; phases are named from measured contact, not from the",
        "sampling grid.",
        "",
        "| sheet | leg span | stride | frames | grid | min margins l/t/r/b | double support (s) | dense stance max \\|y\\| | sha256 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        ...rows.map(
          (row) =>
            `| ${row.file.split("/").pop()} | ${row.leg.toFixed(2)} | ${row.stride.toFixed(3)} | ` +
            `${row.frames} | ${row.grid} | ${row.margins.left}/${row.margins.top}/${row.margins.right}/${row.margins.bottom} | ` +
            `${row.doubleSupport} | ${row.maxDeviation.left.toExponential(1)}/${row.maxDeviation.right.toExponential(1)} | ${row.sha256} |`,
        ),
        "",
        "Phase by sample time, measured at 200 samples per cycle:",
        "",
        "| proportion | sample times and contact phases |",
        "| --- | --- |",
        ...rows.map(
          (row) =>
            `| ${row.name} | ${row.phases.map((entry) => `${entry.time}s ${entry.phase}`).join("; ")} |`,
        ),
        "",
        "At t = 0.5 s both arms are straight: each elbow keeps its rest angle,",
        "and the arms mount on the hip, so both wrists hang below the torso base",
        "among the legs rather than over the torso artwork. The measured offsets",
        "below are the wrist x from the torso axis and the drop below the torso",
        "base, in units:",
        "",
        "| proportion | wrist l offset x | wrist r offset x | wrist drop below torso |",
        "| --- | --- | --- | --- |",
        ...rows.map(
          (row) =>
            `| ${row.name} | ${(row.wrists.left.x - row.wrists.torso.x).toFixed(3)} | ` +
            `${(row.wrists.right.x - row.wrists.torso.x).toFixed(3)} | ` +
            `${(row.wrists.torso.y - row.wrists.left.y).toFixed(3)} |`,
        ),
        "",
      ];
      await writeFile(join(captureDir, "sheets.md"), lines.join("\n"));
    }
    await board?.close();
  });

  test("each proportion renders one framed sheet for one cycle", async () => {
    for (const p of PROPORTIONS) {
      envelopeOf(await store.call("animator_open", { content: JSON.stringify(rigDocument(p)) }));
      const generated = envelopeOf(
        await store.call("animator_generate", {
          base_revision: 0,
          kind: "walk_cycle",
          request: walkRequest(p),
        }),
      );
      assert.ok(generated.node_ids.includes("arm_l"));
      const result = await board.call(STORYBOARD_TOOL, {
        project: ".",
        clip: CLIP,
        skin: SKIN,
        times_s: TIMES,
        layout: { columns: COLUMNS, cell_width: CELL, cell_height: CELL },
        image_budget: BUDGET,
      });
      assert.equal(result.isError, false, result.content[0].text);
      const body = bodyOf(result);
      const image = imageOf(result);
      assert.ok(image, "the storyboard returned no image");
      const bytes = Buffer.from(image.data, "base64");
      const decoded = decodePng(bytes);
      const layout = body.layout;
      assert.equal(decoded.width, layout.width);
      assert.equal(decoded.height, layout.height);
      assert.equal(body.labels?.painted, true, "the sheet carries no painted labels");
      assert.equal(body.frames.length, TIMES.length);

      const boxes = TIMES.map((time, index) => ({ time, box: contentOf(decoded, layout, index) }));
      for (const { time, box } of boxes) {
        assert.ok(box, `t=${time} painted nothing`);
        assert.ok(box.left > 0 && box.right > 0, `t=${time} is clipped horizontally`);
        assert.ok(box.top > 0 && box.bottom > 0, `t=${time} is clipped vertically`);
        assert.ok(box.height > CELL * 0.7, `t=${time} figure is unexpectedly small`);
      }
      // The planted foot owns the lowest pixel row, and the shared camera keeps
      // that row fixed for the whole cycle.
      const bottoms = new Set(boxes.map(({ box }) => box.bottom));
      assert.deepEqual([...bottoms], [8], `bottom margins are not shared: ${[...bottoms]}`);
      const margins = {
        left: Math.min(...boxes.map(({ box }) => box.left)),
        top: Math.min(...boxes.map(({ box }) => box.top)),
        right: Math.min(...boxes.map(({ box }) => box.right)),
        bottom: Math.min(...boxes.map(({ box }) => box.bottom)),
      };

      const { windows, maxDeviation } = await contactWindows(store, p);
      const double = windows
        .filter((window) => window.kind === "double")
        .map((window) => `${window.start_s}-${window.end_s}`)
        .join(", ");
      assert.ok(double.length > 0, `${p.name} measured no double support`);
      assert.ok(
        windows.some((window) => window.kind === "left") &&
          windows.some((window) => window.kind === "right"),
        `${p.name} never reaches single support`,
      );
      assert.equal(phaseAt(windows, 0.8), "double", `${p.name} t=0.8 is not double support`);
      assert.equal(phaseAt(windows, 0.5), "right", `${p.name} t=0.5 is not right single support`);

      // The arms mount on the hip, so at t = 0.5 s they hang straight and the
      // wrists sit below the torso base among the legs, not over the torso art.
      const wristSample = envelopeOf(
        await store.call("animator_sample", {
          clip: CLIP,
          skin: SKIN,
          time_s: 0.5,
          nodes: ["arm_l", "fore_l", "arm_r", "fore_r", "torso"],
        }),
      );
      const wristWorld = Object.fromEntries(
        wristSample.sample.nodes.map((entry) => [entry.id, entry.world]),
      );
      const wristLeft = wristOf(wristWorld.fore_l, p.a2);
      const wristRight = wristOf(wristWorld.fore_r, p.a2);
      assert.ok(
        wristLeft.y < wristWorld.torso.ty && wristRight.y < wristWorld.torso.ty,
        `${p.name} wrists are not below the torso base`,
      );
      assert.ok(
        Math.abs(wristLeft.x - wristWorld.torso.tx) < p.halfWidth &&
          Math.abs(wristRight.x - wristWorld.torso.tx) < p.halfWidth,
        `${p.name} wrists are outside the leg span`,
      );

      const file = `runs/walk-gait-native/${p.name}-walk-native-sheet.png`;
      await writeFile(join(root, file), bytes);
      rows.push({
        name: p.name,
        file,
        sha256: digest(bytes),
        size: `${decoded.width}x${decoded.height}`,
        grid: `${layout.columns}x${layout.cell_width}x${layout.cell_height}`,
        frames: body.frames.length,
        margins,
        legs: legLength(p),
        leg: legLength(p),
        stride: strideUnits(p),
        doubleSupport: double,
        maxDeviation,
        phases: boxes.map(({ time }) => ({ time, phase: phaseAt(windows, time) })),
        wrists: {
          left: wristLeft,
          right: wristRight,
          torso: { x: wristWorld.torso.tx, y: wristWorld.torso.ty },
        },
      });
    }
  });

  test("one cycle keeps one camera and one scale", async () => {
    const p = PROPORTIONS[0];
    envelopeOf(await store.call("animator_open", { content: JSON.stringify(rigDocument(p)) }));
    envelopeOf(
      await store.call("animator_generate", {
        base_revision: 0,
        kind: "walk_cycle",
        request: walkRequest(p),
      }),
    );
    const render = async (columns) => {
      const result = await board.call(STORYBOARD_TOOL, {
        project: ".",
        clip: CLIP,
        skin: SKIN,
        times_s: TIMES,
        layout: { columns, cell_width: CELL, cell_height: CELL },
        image_budget: BUDGET,
      });
      assert.equal(result.isError, false, result.content[0].text);
      return { body: bodyOf(result), decoded: decodePng(Buffer.from(imageOf(result).data, "base64")) };
    };
    const three = await render(3);
    const five = await render(5);
    assert.equal(five.body.layout.columns, 5);
    for (let index = 0; index < TIMES.length; index += 1) {
      const left = cellPixels(three.decoded, three.body.layout, index);
      const right = cellPixels(five.decoded, five.body.layout, index);
      assert.deepEqual(
        digest(left),
        digest(right),
        `t=${TIMES[index]} moved when the column layout changed`,
      );
    }
  });

  test("straight hip-mounted arms hang below the torso at t = 0.5 s", async () => {
    const p = PROPORTIONS[0];
    envelopeOf(await store.call("animator_open", { content: JSON.stringify(rigDocument(p)) }));
    envelopeOf(
      await store.call("animator_generate", {
        base_revision: 0,
        kind: "walk_cycle",
        request: walkRequest(p),
      }),
    );
    const body = envelopeOf(
      await store.call("animator_sample", {
        clip: CLIP,
        skin: SKIN,
        time_s: 0.5,
        nodes: ["arm_l", "fore_l", "arm_r", "fore_r", "torso"],
      }),
    );
    const world = Object.fromEntries(body.sample.nodes.map((entry) => [entry.id, entry.world]));
    const angle = (matrix) => Math.atan2(matrix.m12, matrix.m11);
    // Both elbows keep the rest angle, so each arm stays a straight chain.
    assert.ok(Math.abs(angle(world.arm_l) - angle(world.fore_l)) < 1e-9, "left arm is not straight");
    assert.ok(Math.abs(angle(world.arm_r) - angle(world.fore_r)) < 1e-9, "right arm is not straight");
    // The arms mount on the hip, so the real wrists (the fore bone's local
    // [a2, 0]) sit below the torso base among the legs, not over torso art.
    const left = wristOf(world.fore_l, p.a2);
    const right = wristOf(world.fore_r, p.a2);
    assert.ok(left.y < world.torso.ty && right.y < world.torso.ty, "wrists are not below the torso base");
    assert.ok(
      Math.abs(left.x - world.torso.tx) < p.halfWidth &&
        Math.abs(right.x - world.torso.tx) < p.halfWidth,
      "wrists are outside the leg span",
    );
    console.log(
      `ARMS t=0.5 wrist_l=(${left.x.toFixed(3)}, ${left.y.toFixed(3)}) ` +
        `wrist_r=(${right.x.toFixed(3)}, ${right.y.toFixed(3)}) ` +
        `torso=(${world.torso.tx.toFixed(3)}, ${world.torso.ty.toFixed(3)})`,
    );
  });
});
