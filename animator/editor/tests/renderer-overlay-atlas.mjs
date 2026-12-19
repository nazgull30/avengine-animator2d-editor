// node --experimental-strip-types --test tests/renderer-overlay-atlas.mjs
//
// The atlas selection outline is derived from the live sample the stage draws:
// one dashed outline and one fill per named attachment, whichever shape kind it
// uses, and nothing at all for an empty selection or an attachment the sample
// does not carry. The checks read plain numbers, never an image.
import assert from "node:assert/strict";
import { test } from "node:test";
import { atlasOutline, worldToScreen } from "../src/renderer/overlays/index.ts";
import { view } from "./fixtures/webgpu-overlays.mjs";

const affine = (tx, ty, angle = 0) => ({
  m11: Math.cos(angle),
  m12: -Math.sin(angle),
  m21: Math.sin(angle),
  m22: Math.cos(angle),
  tx,
  ty,
});

const pivot = { offset: { x: 0, y: 0 } };

const sample = {
  nodes: [],
  slots: [{ id: "slot", bone: "root", visible: true }],
  meshes: [
    {
      slot: "slot",
      attachment: "mesh",
      source_attachment: "mesh",
      layer: "base",
      draw_order: 0,
      asset: "sheet",
      region: [0, 0, 8, 8],
      position_space: "document",
      uv_space: "region",
      positions: [
        { x: 0, y: 0 },
        { x: 2, y: 0 },
        { x: 2, y: 2 },
        { x: 0, y: 2 },
        { x: 1, y: 1 },
      ],
      uvs: [],
      indices: [0, 1, 2, 0, 2, 3],
    },
  ],
  drawables: [
    {
      slot: "slot",
      attachment_id: "image",
      attachment_world: affine(1, 1),
      pivot,
      kind: { kind: "image", asset: "sheet", region: [0, 0, 8, 8], size: { x: 2, y: 2 } },
    },
    {
      slot: "slot",
      attachment_id: "circle",
      attachment_world: affine(0, 0),
      pivot,
      kind: { kind: "circle", radius: 1 },
    },
    {
      slot: "slot",
      attachment_id: "polygon",
      attachment_world: affine(0, 0),
      pivot,
      kind: {
        kind: "polygon",
        points: [
          { x: 0, y: 0 },
          { x: 2, y: 0 },
          { x: 1, y: 2 },
        ],
      },
    },
    {
      slot: "slot",
      attachment_id: "mesh",
      attachment_world: affine(0, 0),
      pivot,
      kind: {
        kind: "mesh",
        asset: "sheet",
        region: [0, 0, 8, 8],
        vertices: [],
        uvs: [],
        triangles: [],
      },
    },
  ],
};

test("a named image draws one dashed outline over its affine rectangle", () => {
  const draw = atlasOutline(view, sample, ["image"]);
  assert.ok(draw);
  assert.equal(draw.primitives.length, 2);
  const [fill, outline] = draw.primitives;
  assert.equal(fill.kind, "polygon");
  assert.equal(fill.fill.alpha, 0.1);
  assert.equal(outline.kind, "polyline");
  assert.equal(outline.closed, true);
  assert.deepEqual(outline.stroke.dash, [7, 5]);
  // The attachment sits at world (1, 1) with a 2 × 2 extent, so its top-left
  // corner projects through the shared camera.
  const corner = worldToScreen(view, { x: 0, y: 0 });
  assert.deepEqual(outline.points[0], corner);
  assert.deepEqual(outline.points[2], worldToScreen(view, { x: 2, y: 2 }));
});

test("circle, polygon and mesh keep a closed outline of their own shape", () => {
  for (const [id, points] of [
    ["circle", 24],
    ["polygon", 3],
    ["mesh", 4],
  ]) {
    const draw = atlasOutline(view, sample, [id]);
    assert.ok(draw, `${id} draws`);
    const outline = draw.primitives[1];
    assert.equal(outline.kind, "polyline");
    assert.equal(outline.points.length, points, `${id} point count`);
    assert.equal(outline.closed, true);
  }
});

test("several attachments and a duplicate id stay one outline each", () => {
  const draw = atlasOutline(view, sample, ["image", "circle", "image"]);
  assert.equal(draw.primitives.length, 4);
});

test("an empty selection or an unknown id draws nothing", () => {
  assert.equal(atlasOutline(view, sample, []), null);
  assert.equal(atlasOutline(view, sample, undefined), null);
  assert.equal(atlasOutline(view, sample, ["absent"]), null);
});
