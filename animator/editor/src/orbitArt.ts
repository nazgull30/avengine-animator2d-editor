// Illustrated Orbit parts shared by the editor stage and the shipped artwork.
//
// Orbit is the studio's default project. Its rig is a plain humanoid envelope, so
// the shell draws the illustrated parts on top of the document geometry. The
// same painter renders the portable artwork that now ships with the demo and the
// `orbit` example, so the vector drawing and the baked texture cannot drift.
//
// Coordinates are joint-local rig units, Y down. Index order is the `orbitIds`
// order in `sampleStage.ts`; `orbitArt(0)` (root) has no drawing and stays a
// plain envelope.

import { Graphics } from "pixi.js";

export const ink = 0x192331,
  ivory = 0xffefcf,
  orange = 0xff9842,
  rust = 0xc45327,
  slate = 0x435369,
  light = 0xffbe61;
export function orbitArt(i: number) {
  const g = new Graphics();
  function box(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    c: number,
    b = 0,
  ) {
    g.roundRect(x, y, w, h, r).fill(c);
    if (b) g.stroke({ color: ink, width: b });
  }
  function dot(x: number, y: number, r: number, c: number) {
    g.circle(x, y, r).fill(c);
  }
  if (i === 3) {
    box(-35, -96, 5, 34, 2, slate);
    dot(-33, -95, 8, ink);
    dot(-33, -95, 5, 0xff8163);
    box(-69, -58, 139, 39, 12, orange, 5);
    box(-59, -83, 118, 87, 35, ivory, 5);
    box(-51, -72, 102, 67, 29, 0xe3c7a6);
    box(-47, -69, 98, 61, 26, ink);
    box(-41, -64, 85, 21, 10, 0x293848);
    for (const x of [-18, 21]) {
      box(x, -50, 10, 22, 5, 0x74f4d0);
      dot(x + 5, -45, 3, 0xe5fff6);
    }
    g.moveTo(-2, -27)
      .quadraticCurveTo(4, -22, 10, -27)
      .stroke({ color: 0x74f4d0, width: 3, cap: "round" });
    box(-67, -48, 7, 17, 3, rust);
    box(61, -48, 7, 17, 3, rust);
    box(-16, -82, 28, 5, 2, orange);
  } else if (i === 2) {
    box(-38, -81, 76, 80, 22, orange, 5);
    box(-31, -69, 62, 60, 15, light);
    box(-27, -62, 54, 46, 12, ivory, 3);
    box(-18, -52, 36, 13, 5, slate);
    for (let n = 0; n < 3; n++)
      box(-14 + n * 10, -49, 7, 7, 2, n === 2 ? ink : 0x6ce1bc);
    box(-13, -32, 26, 4, 2, 0xd19356);
    box(-31, -88, 62, 14, 7, rust, 4);
  } else if (i === 1) {
    box(-36, -15, 72, 32, 13, slate, 5);
    box(-14, -10, 28, 17, 4, orange, 3);
  } else if (i >= 4) {
    const upper = i % 2 === 0,
      leg = i >= 8,
      w = leg ? 32 : 27;
    box(-w / 2 + 5, 0, w - 10, 52, 7, slate, 4);
    dot(0, 0, 16, ink);
    dot(0, 0, 11, slate);
    box(
      -w / 2,
      upper ? 4 : 8,
      w,
      upper ? 35 : 37,
      10,
      upper ? ivory : orange,
      4,
    );
    box(-w / 2 + 4, upper ? 10 : 13, 5, 18, 2, upper ? 0xffffff : light);
    if (!upper) {
      box(-w / 2, 35, w, 9, 3, rust, 3);
      if (leg) {
        box(i === 9 ? -26 : -17, 44, 43, 23, 9, ivory, 4);
        box(i === 9 ? -27 : -18, 60, 45, 9, 4, ink);
      } else {
        box(-15, 45, 30, 29, 11, slate, 4);
        box(8, 45, 12, 19, 6, slate, 3);
      }
    }
  }
  return g;
}
