// node --experimental-strip-types --test tests/stage-fit-balance.mjs
//
// The live Rust stage has no scene graph and no pixel readback, so the camera
// fit and the balance silhouette read the sampled geometry the canvas draws.
// These checks pin that model without a browser: ring orientation and extents,
// mesh boundary loops, the fitted zoom and centre, the whole-clip union, the
// guide points a fit includes, and the Orbit framing that an open fit keeps.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildBalanceOverlay,
  meshOutline,
  ringArea,
  sampleBounds,
  silhouetteFromSample,
} from "../src/silhouetteBalance.ts";
import { fitStageCamera } from "../src/stageFit.ts";

const identity = { m11: 1, m12: 0, m21: 0, m22: 1, tx: 0, ty: 0 };

function rect(x, y, width, height, slot = "slot") {
  return {
    slot,
    attachment_id: `shape-${slot}`,
    attachment_world: { ...identity, tx: x, ty: y },
    pivot: { offset: { x: 0, y: 0 } },
    kind: { kind: "rect", size: { x: width, y: height } },
  };
}

function pose(drawables, nodes = []) {
  const slots = [...new Set(drawables.map((drawable) => drawable.slot))].map(
    (id) => ({ id, bone: id, visible: true }),
  );
  return { nodes, slots, drawables };
}

const report = {
  center_of_mass: { total_mass: 1, center: { x: 0, y: 0 }, segments: [] },
  support_points: [],
  support_region: [],
  relation: "inside",
  signed_distance: 0,
};

test("silhouette rings are outer contours of the visible sampled geometry", () => {
  const sample = pose([rect(0, 0, 100, 200)]);
  const rings = silhouetteFromSample(sample);
  assert.equal(rings.length, 1);
  assert(ringArea(rings[0]) > 0, "an outer ring is counter-clockwise");
  assert.deepEqual(
    [
      Math.min(...rings[0].map((point) => point.x)),
      Math.max(...rings[0].map((point) => point.x)),
      Math.min(...rings[0].map((point) => point.y)),
      Math.max(...rings[0].map((point) => point.y)),
    ],
    [-50, 50, -100, 100],
  );

  const hidden = {
    ...sample,
    slots: [{ id: "slot", bone: "slot", visible: false }],
  };
  assert.deepEqual(silhouetteFromSample(hidden), []);
});

test("a circle ring keeps its radius and a polygon keeps its own winding", () => {
  const circle = pose([
    {
      slot: "slot",
      attachment_id: "disc",
      attachment_world: { ...identity, tx: 10, ty: -20 },
      pivot: { offset: { x: 0, y: 0 } },
      kind: { kind: "circle", radius: 30 },
    },
  ]);
  const [disc] = silhouetteFromSample(circle);
  assert(ringArea(disc) > 0);
  const radius = Math.max(...disc.map((point) => Math.hypot(point.x - 10, point.y + 20)));
  assert(Math.abs(radius - 30) < 1e-6);
  assert(disc.length >= 16, "a circle is a smooth polygon, not four corners");

  // Clockwise authored points are re-oriented so a hole cannot hide the fill.
  const polygon = pose([
    {
      slot: "slot",
      attachment_id: "triangle",
      attachment_world: identity,
      pivot: { offset: { x: 0, y: 0 } },
      kind: {
        kind: "polygon",
        points: [
          { x: 0, y: 0 },
          { x: 0, y: 100 },
          { x: 100, y: 0 },
        ],
      },
    },
  ]);
  const [triangle] = silhouetteFromSample(polygon);
  assert(ringArea(triangle) > 0);
  assert.equal(triangle.length, 3);
});

test("mesh outlines trace single-use edges into one loop per island", () => {
  // Two triangles sharing an edge form a square; a second square is separate.
  const square = { positions: [], indices: [] };
  square.positions = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  square.indices = [0, 1, 2, 0, 2, 3];
  const rings = meshOutline(square.positions, square.indices);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 4);
  assert(Math.abs(Math.abs(ringArea(rings[0])) - 100) < 1e-9);

  const island = {
    positions: [...square.positions, ...square.positions.map(({ x, y }) => ({ x: x + 40, y }))],
    indices: [...square.indices, ...square.indices.map((index) => index + 4)],
  };
  assert.equal(meshOutline(island.positions, island.indices).length, 2);
});

test("a fit frames the measured pose with its padding", () => {
  const camera = fitStageCamera({
    sample: pose([rect(0, 0, 100, 200)]),
    width: 800,
    height: 600,
    pixelsPerUnit: 1,
  });
  // The tight axis is the height: (600 - 96) / 200.
  assert.equal(camera.zoom, 2.52);
  assert.deepEqual(camera.center, { x: 0, y: 0 });
  assert.equal(camera.x, 0);
  assert.equal(camera.y, 0);
  assert.equal(camera.follow, true, "a fitted camera keeps following the clip");

  const offset = fitStageCamera({
    sample: pose([rect(120, 240, 100, 200)]),
    width: 800,
    height: 600,
    pixelsPerUnit: 2,
  });
  assert.equal(offset.zoom, 2.52 / 2, "the document scale divides the fit");
  assert.deepEqual(offset.center, { x: 120, y: -240 }, "the centre is Y-down");
});

test("a whole-clip fit includes every sampled frame of the live clip", () => {
  const requests = [];
  const lower = pose([rect(0, 0, 100, 100)]);
  const higher = pose([rect(0, 400, 100, 100)]);
  const session = {
    sample(request) {
      requests.push(request.time_s);
      return request.time_s >= 0.5 ? higher : lower;
    },
    mesh() {
      throw Error("no mesh geometry in this fixture");
    },
  };
  const camera = fitStageCamera({
    sample: lower,
    live: {
      session,
      clip: { id: "walk", duration_s: 1 },
      skin: "default",
      time_s: 0,
    },
    width: 800,
    height: 600,
    pixelsPerUnit: 1,
  });
  assert(requests.length >= 8, "a fit samples the clip at even steps");
  assert(!requests.includes(0), "the playhead pose is measured once, not again");
  // The union spans y -50 to 450, so the tight axis is the 500-unit height.
  assert.equal(camera.zoom, (600 - 96) / 500);
  assert.deepEqual(camera.center, { x: 0, y: -200 });
});

test("edited path points and constraint poles widen the fit", () => {
  const sample = pose([rect(0, 0, 100, 100)]);
  const posing = {
    session: {},
    snapshot: {
      document: {
        constraints: [
          {
            enabled: true,
            kind: { kind: "two_bone_ik", pole: { x: 0, y: 600 } },
          },
          { enabled: false, kind: { kind: "ik", pole: { x: 0, y: -600 } } },
        ],
      },
    },
    clip: { id: "walk", duration_s: 0 },
    skin: "default",
    time_s: 0,
    autoKey: true,
    mutate() {},
  };
  const camera = fitStageCamera({
    sample,
    posing,
    width: 800,
    height: 600,
    pixelsPerUnit: 1,
  });
  assert.equal(camera.zoom, (600 - 96) / 650, "an enabled pole is framed");
  assert.deepEqual(camera.center, { x: 0, y: -275 });

  const pathPosing = {
    ...posing,
    snapshot: { document: { constraints: [] } },
    pathId: "route",
    constraint: {
      kind: "bone_path",
      path: {
        start: { x: -40, y: 0 },
        segments: [
          { kind: "line", to: { x: 0, y: 200 } },
          {
            kind: "cubic",
            control1: { x: 0, y: 300 },
            control2: { x: 0, y: 400 },
            to: { x: 0, y: 500 },
          },
        ],
      },
    },
  };
  const pathCamera = fitStageCamera({
    sample,
    posing: pathPosing,
    width: 800,
    height: 600,
    pixelsPerUnit: 1,
  });
  assert.equal(pathCamera.zoom, (600 - 96) / 550);
  assert.deepEqual(pathCamera.center, { x: 0, y: -225 });
});

test("the Orbit framing survives an open fit at unit scale", () => {
  const orbit = pose(
    [rect(0, 0, 240, 260)],
    [
      { id: "root", world: { ...identity, ty: -145 } },
      { id: "head", world: { ...identity, ty: -15 } },
    ],
  );
  assert.deepEqual(
    fitStageCamera({
      sample: orbit,
      width: 1200,
      height: 800,
      pixelsPerUnit: 1,
      preserveOrbit: true,
    }),
    { x: 0, y: 0, zoom: 1 },
  );
  // A requested fit still frames the rig, so the Fit control always answers.
  assert.equal(
    fitStageCamera({
      sample: orbit,
      width: 1200,
      height: 800,
      pixelsPerUnit: 1,
    }).zoom,
    (800 - 96) / 275,
  );
  // A pane too small for the authored framing refits instead of clipping.
  assert(
    fitStageCamera({
      sample: orbit,
      width: 240,
      height: 800,
      pixelsPerUnit: 1,
      preserveOrbit: true,
    }).zoom < 1,
  );
});

test("an empty pose keeps a centred unit camera that still follows", () => {
  const empty = { nodes: [], slots: [], drawables: [] };
  assert.deepEqual(
    fitStageCamera({
      sample: empty,
      width: 800,
      height: 600,
      pixelsPerUnit: 1,
    }),
    { x: 0, y: 0, zoom: 1, center: { x: 0, y: 0 }, follow: true },
  );
  assert.equal(
    fitStageCamera({
      sample: pose([rect(0, 0, 100, 100)]),
      width: 0,
      height: 600,
      pixelsPerUnit: 1,
    }).follow,
    true,
  );
});

test("bounds include node origins that carry no artwork", () => {
  const sample = pose([rect(0, 0, 100, 100)], [
    { id: "tip", world: { ...identity, tx: 0, ty: 400 } },
  ]);
  const bounds = sampleBounds(sample);
  assert.deepEqual(bounds, { minX: -50, minY: -50, maxX: 50, maxY: 400 });
});

test("a measurement that collapses to one point asks for no camera", () => {
  // Nodes at the origin with no drawn attachment: the live frame of a skin
  // that maps nothing, or a slot whose default attachment is absent. A fit
  // used to answer with a unit camera centred on that point, which dropped the
  // framing the user or the previous fit had when a skin and clip came back.
  const point = pose([], [{ id: "root", world: { ...identity } }]);
  assert.equal(
    fitStageCamera({ sample: point, width: 920, height: 483, pixelsPerUnit: 1 }),
    null,
  );
  // One flat axis still fits through the other, so a level rig keeps a camera.
  const level = pose([], [
    { id: "a", world: { ...identity, tx: -100 } },
    { id: "b", world: { ...identity, tx: 100 } },
  ]);
  assert.equal(
    fitStageCamera({ sample: level, width: 920, height: 483, pixelsPerUnit: 1 }).zoom,
    (920 - 96) / 200,
  );
});

test("the balance overlay reports its geometric silhouette honestly", () => {
  const sample = pose([rect(0, 0, 160, 240)]);
  const overlay = buildBalanceOverlay(sample, () => report);
  assert.equal(overlay.silhouette.length, 1);
  assert.equal(overlay.silhouetteError, undefined);
  assert.equal(overlay.report, report);

  const hidden = buildBalanceOverlay(
    { ...sample, slots: [{ id: "slot", bone: "slot", visible: false }] },
    () => report,
  );
  assert.deepEqual(hidden.silhouette, []);
  assert.match(hidden.silhouetteError, /no visible geometry/);

  const failing = buildBalanceOverlay(sample, () => {
    throw Error("no segment masses");
  });
  assert.equal(failing.silhouette.length, 1);
  assert.equal(failing.report, undefined);
  assert.match(failing.balanceError, /Balance unavailable: no segment masses/);
});
