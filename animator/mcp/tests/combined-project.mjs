// The one project the combined acceptance checks author, render and export.
//
// Animated range masks, constrained shear, keyed path deformation and the
// two-color slot tint live in a single document here, so the MCP acceptance
// (`standalone-combined-acceptance.mjs`) and the browser capture acceptance
// (`../../editor/tests/combined-stage.mjs`) describe the same project instead of
// drifting apart. The document is authored at v8 and gains v9 only when the
// first mask key is written.

const CHAIN = ["root", "mid", "tip"];
const SLOT = "body";
const DECO = "deco";
const ATTACHMENT = "skin";
const CLIP = "wave";
const DURATION_S = 2;
const MASK = "clip_body";

const LIGHT_START = { r: 0.2, g: 0.4, b: 1, a: 1 };
const LIGHT_END = { r: 1, g: 0.25, b: 0.25, a: 1 };
const DARK_START = { r: 0, g: 0, b: 0.1, a: 1 };
const DARK_END = { r: 0.05, g: 0, b: 0.2, a: 1 };

/// A triangle inside the body slot's 8x8 rect, so activation itself is visible:
/// a probe inside the triangle always draws, one inside the rect but outside the
/// triangle only draws while the mask is inactive.
const POLYGON = [
  { x: -4, y: -4 },
  { x: 4, y: -4 },
  { x: 0, y: 4 },
];

const offsets = (dx) => POLYGON.map(() => ({ x: dx, y: 0 }));

const round = (value) => {
  const rounded = Math.round(value * 1e9) / 1e9;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const node = (id, parent, length = 1) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length,
});

const rect = (size) => ({ kind: "rect", size });

/// One cubic curve with a start knot and two handles: four authored points.
const curvePath = () => ({
  start: { x: 0, y: 0 },
  segments: [
    {
      kind: "cubic",
      control1: { x: 1, y: 1 },
      control2: { x: 2, y: -1 },
      to: { x: 4, y: 0 },
    },
  ],
});

/// A v8 rig with a three-joint chain, a separate `flap` bone that the path
/// never solves, two drawable slots in one mask range and both tint ends.
const document = () => ({
  schema_version: 8,
  name: "combined_acceptance",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: {
    nodes: [
      // `base` carries the masked, tinted slot and never moves, so the mask
      // outline itself can be judged in fixed pixels while the chain below it
      // is swept by the path constraint.
      node("base", null),
      ...CHAIN.map((id, index) => node(id, index === 0 ? "base" : CHAIN[index - 1])),
      node("flap", "root"),
    ],
  },
  slots: [
    {
      id: SLOT,
      name: "Body",
      bone: "base",
      layer: "base",
      default_attachment: ATTACHMENT,
      draw_order: 0,
      tint: LIGHT_END,
      dark_tint: DARK_END,
    },
    {
      id: DECO,
      name: "Deco",
      bone: "mid",
      layer: "base",
      default_attachment: "trim",
      draw_order: 1,
    },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: SLOT,
          attachments: [
            {
              id: ATTACHMENT,
              name: "Skin",
              pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
              kind: rect({ x: 8, y: 8 }),
            },
          ],
        },
        {
          slot: DECO,
          attachments: [
            {
              id: "trim",
              name: "Trim",
              pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
              kind: rect({ x: 4, y: 4 }),
            },
          ],
        },
      ],
    },
  ],
  clips: [
    {
      id: CLIP,
      name: "Wave",
      duration_s: DURATION_S,
      looping: true,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [],
    },
  ],
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  constraints: [],
});

/// The same rig without a mask, tint or path member, for the version boundary.
const legacyDocument = () => {
  const doc = document();
  return {
    ...doc,
    schema_version: 1,
    name: "legacy_combined",
    slots: [
      {
        id: SLOT,
        name: "Body",
        bone: "base",
        layer: "base",
        default_attachment: ATTACHMENT,
        draw_order: 0,
      },
      {
        id: DECO,
        name: "Deco",
        bone: "mid",
        layer: "base",
        default_attachment: "trim",
        draw_order: 1,
      },
    ],
    skins: [doc.skins[0]],
    constraints: undefined,
  };
};

const pathConstraint = () => ({
  type: "add_constraint",
  id: "path_pin",
  enabled: true,
  kind: { kind: "bone_path", chain: CHAIN, path: curvePath(), spacing: 1, start: 0 },
});

const pathStartKey = (time_s, value) => ({
  type: "set_path_key",
  clip: CLIP,
  constraint: "path_pin",
  channel: "start",
  time_s,
  value,
});

const deformKey = (time_s, offsetsValue) => ({
  type: "set_path_deform_key",
  clip: CLIP,
  constraint: "path_pin",
  time_s,
  offsets: offsetsValue,
});

const shearKey = (target, time_s, value) => ({
  type: "set_keyframe",
  clip: CLIP,
  node: target,
  channel: "shear",
  time_s,
  value,
  interpolation: { mode: "linear" },
});

const colorKey = (layer, time_s, color) => ({
  type: "set_slot_color_key",
  clip: CLIP,
  slot: SLOT,
  layer,
  time_s,
  color,
});

const maskKey = (time_s, active, offsetsValue) => ({
  type: "set_mask_key",
  mask: MASK,
  clip: CLIP,
  time_s,
  active,
  offsets: offsetsValue,
});

/// The animated mask itself, authored by patch before the keyed batch.
const createMask = {
  op: "create",
  kind: "clip_mask",
  value: {
    id: MASK,
    bone: "base",
    polygon: POLYGON,
    first: SLOT,
    last: SLOT,
  },
};

/// The combined keyed authoring run: the path constraint with its placement and
/// deformation keys, shear on the off-chain bone and the constrained middle
/// joint, both tint ends, and four mask keys that keep the outline moving,
/// switch the mask off at one second and back on at 1.5 s.
const combinedBatch = () => [
  pathConstraint(),
  pathStartKey(0, 0),
  pathStartKey(1.5, 3),
  deformKey(1, [{ point: 1, offset: { x: 0, y: 1 } }]),
  shearKey("flap", 0, { x: 0, y: 0 }),
  shearKey("flap", 1.5, { x: 0.4, y: -0.2 }),
  shearKey("mid", 0, { x: 0, y: 0 }),
  shearKey("mid", 1.5, { x: 0.3, y: 0.2 }),
  colorKey("light", 0, LIGHT_START),
  colorKey("light", 1.5, LIGHT_END),
  colorKey("dark", 0, DARK_START),
  colorKey("dark", 1.5, DARK_END),
  maskKey(0, true, offsets(0)),
  maskKey(1, false, offsets(0)),
  maskKey(1.5, true, offsets(1)),
];

/// The same batch without the mid shear, the reference the path solve must
/// keep the sheared chain joint's sample and tangent against.
const batchWithoutMidShear = () => combinedBatch().filter((command) => command.node !== "mid");


export {
ATTACHMENT,
CHAIN,
CLIP,
DARK_END,
DARK_START,
DECO,
DURATION_S,
LIGHT_END,
LIGHT_START,
MASK,
POLYGON,
SLOT,
batchWithoutMidShear,
colorKey,
combinedBatch,
createMask,
curvePath,
deformKey,
document,
legacyDocument,
maskKey,
node,
offsets,
pathConstraint,
pathStartKey,
rect,
round,
shearKey,
};
