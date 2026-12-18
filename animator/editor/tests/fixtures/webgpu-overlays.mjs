// Shared overlay fixtures: a mirrored two-bone rig with every supported handle
// kind, an authored path with a cubic and a line, and a sampled motion guide.
// They use plain world coordinates so drawing tests never need a session.

export const view = { x: 320, y: 180, scale: 2.5 };

export const bones = [
  { id: "root", from: { x: -0.4, y: 0 }, to: { x: 0.8, y: -0.6 }, selected: true },
  { id: "tip", from: { x: 0.8, y: -0.6 }, to: { x: 1.4, y: -1.2 } },
  { id: "degenerate", from: { x: 0.2, y: 0.1 }, to: { x: 0.2, y: 0.1 } },
];

export const joints = [
  { id: "root", point: { x: -0.4, y: 0 }, selected: true },
  { id: "elbow", point: { x: 0.8, y: -0.6 } },
];

export const handles = [
  {
    id: "root",
    kind: "joint",
    point: { x: -0.4, y: 0 },
    label: "Move Root",
    link: { x: 0.1, y: 0.2 },
  },
  {
    id: "reach",
    kind: "target",
    point: { x: 1.6, y: -0.9 },
    label: "IK target · Reach",
    link: { x: 1.4, y: -1.2 },
  },
  {
    id: "look",
    kind: "aim",
    point: { x: 2.1, y: -0.2 },
    label: "Look at target · Look",
    link: { x: 1.4, y: -1.2 },
  },
  {
    id: "stand",
    kind: "lock",
    point: { x: -1.2, y: -2 },
    label: "Foot lock anchor · Stand",
  },
  {
    id: "reach-pole",
    kind: "pole",
    point: { x: 0.6, y: -1.8 },
    label: "Add IK pole · Reach (all clips)",
    proposed: true,
    link: { x: 1.1, y: -0.8 },
  },
  {
    id: "route start",
    kind: "anchor",
    point: { x: -2, y: 1 },
    label: "Path start (all clips)",
  },
  {
    id: "route 1 control1",
    kind: "control",
    point: { x: -1, y: 2.4 },
    label: "Path 1 control1 (all clips)",
    link: { x: -0.5, y: 1.1 },
  },
  {
    id: "arm@0.5",
    kind: "point",
    point: { x: -1.6, y: -1.1 },
    label: "Arm at 0.5 s",
  },
];

export const path = {
  start: { x: -2, y: 1 },
  closed: false,
  segments: [
    {
      kind: "cubic",
      control1: { x: -1, y: 2.4 },
      control2: { x: 0.4, y: 2.2 },
      to: { x: 1.1, y: 1 },
    },
    { kind: "line", to: { x: 2.4, y: -0.3 } },
  ],
};

export const closedPath = {
  start: { x: 0, y: 0 },
  closed: true,
  segments: [
    { kind: "line", to: { x: 2, y: 0 } },
    { kind: "line", to: { x: 1, y: 1.6 } },
  ],
};

export const motion = {
  points: [
    { time_s: 0, x: 0, y: 0, speed_units_per_s: 1, speed_ratio: 0, color: 0x56caff },
    { time_s: 0.5, x: 0.9, y: 0.4, speed_units_per_s: 2, speed_ratio: 0.5, color: 0x6ce1bc },
    { time_s: 1, x: 1.5, y: 1.1, speed_units_per_s: 3, speed_ratio: 1, color: 0xff6b6b },
  ],
  min_speed_units_per_s: 1,
  max_speed_units_per_s: 3,
  peak_time_s: 1,
  stationary: false,
};

export const pane = { width: 1280, height: 720 };
