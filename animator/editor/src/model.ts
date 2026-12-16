// Temporary fixture: explicit held drawings only. No curve sampling or runtime interpolation.
export const fps = 24,
  end = 48;
export const modes = ["Setup", "Animate", "Graph", "Preview"] as const;
export type Mode = (typeof modes)[number];
export type Transform = { x: number; y: number; angle: number };
export type Joint = Transform & {
  name: string;
  parent: number;
  color: string;
  length: number;
  keys: Record<number, number>;
};
const mint = "#66e2bf",
  red = "#ff927d",
  blue = "#89b6ff",
  gold = "#fac371";
const still = { 0: 0, 48: 0 };
const joint = (
  name: string,
  parent: number,
  x: number,
  y: number,
  length: number,
  color: string,
  keys = still as Record<number, number>,
): Joint => ({ name, parent, x, y, length, color, angle: 0, keys });
export const rig = [
  joint("Root", -1, 0, 0, 0, mint),
  joint("Pelvis", 0, 0, -117, 0, mint, { 0: 0, 12: 3, 24: 0, 36: -3, 48: 0 }),
  joint("Chest", 1, 0, 0, -81, mint, {
    0: 0,
    6: -3,
    12: -5,
    18: -3,
    24: 0,
    30: 3,
    36: 5,
    42: 3,
    48: 0,
  }),
  joint("Head", 2, 0, -82, -46, gold, {
    0: 0,
    12: 7,
    18: 4,
    24: 0,
    36: -7,
    42: -4,
    48: 0,
  }),
  joint("Upper arm.L", 2, -47, -60, 54, blue, {
    0: 27,
    12: 17,
    24: 27,
    36: 39,
    48: 27,
  }),
  joint("Forearm.L", 4, 0, 54, 51, blue, {
    0: -14,
    12: -9,
    24: -14,
    36: -21,
    48: -14,
  }),
  joint("Upper arm.R", 2, 47, -60, 54, red, {
    0: -49,
    6: -68,
    12: -87,
    18: -91,
    24: -87,
    30: -91,
    36: -87,
    42: -68,
    48: -49,
  }),
  joint("Forearm.R", 6, 0, 54, 51, red, {
    0: -92,
    6: -99,
    12: -117,
    18: -68,
    24: -117,
    30: -68,
    36: -117,
    42: -99,
    48: -92,
  }),
  joint("Thigh.L", 1, -22, 0, 51, blue, {
    0: 14,
    12: 17,
    24: 14,
    36: 11,
    48: 14,
  }),
  joint("Shin.L", 8, 0, 51, 52, blue, {
    0: -9,
    12: -13,
    24: -9,
    36: -5,
    48: -9,
  }),
  joint("Thigh.R", 1, 22, 0, 51, red, {
    0: -14,
    12: -17,
    24: -14,
    36: -11,
    48: -14,
  }),
  joint("Shin.R", 10, 0, 51, 52, red, { 0: 9, 12: 13, 24: 9, 36: 5, 48: 9 }),
];
export function held(joint: Joint, frame: number) {
  const key = Object.keys(joint.keys)
    .map(Number)
    .filter((k) => k <= frame)
    .at(-1)!;
  return joint.keys[key];
}
export function depth(i: number): number {
  return i < 0 ? -1 : 1 + depth(rig[i].parent);
}
