// Assembly placement, reassignment and stacking plans, headlessly.
//
//   node --test tests/assembly-placement-plan.mjs
//
// `src/assembly/placement.ts` imports only types, so it is transpiled to a
// temporary ESM copy and asserted directly. The arithmetic and the refusals
// mirror the document crate: source pixels, a pivot in source pixels, whole
// clockwise quarter turns and a scale in rig units per pixel.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const out = ts.transpileModule(
  await readFile(join(editor, "src/assembly/placement.ts"), "utf8"),
  {
    fileName: "placement.ts",
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  },
).outputText;
const dir = await mkdtemp(join(tmpdir(), "assembly-placement-"));
process.once("exit", () => rm(dir, { recursive: true, force: true }));
const file = join(dir, "placement.mjs");
await writeFile(file, out);
const {
  createPlacedCommand,
  currentSelection,
  defaultScale,
  drawOrderCommand,
  drawOrderProblem,
  nextAttachmentId,
  placementCommand,
  placementGeometry,
  placementProblem,
  pivotOf,
  previewPivot,
  reorderSlots,
  reassignCommand,
  reassignProblem,
  slotHolding,
  slotOrder,
  sourceExtent,
  turnsOf,
  wrapTurns,
} = await import(pathToFileURL(file).href);

/** One 40-pixel unit document with four slots and a two-slot skin. */
function document() {
  return {
    schema_version: 9,
    name: "assembly",
    units: { pixels_per_unit: 40 },
    skeleton: { nodes: [] },
    slots: [
      { id: "leg_l", name: "Leg L", bone: "leg", layer: "main", default_attachment: null, draw_order: 30 },
      { id: "arm_l", name: "Arm L", bone: "arm", layer: "main", default_attachment: null, draw_order: 10 },
      { id: "body", name: "Body", bone: "body", layer: "main", default_attachment: "body.art", draw_order: 20 },
      { id: "hand", name: "Hand", bone: "arm", layer: "main", default_attachment: null, draw_order: 40 },
    ],
    skins: [
      {
        id: "default",
        name: "Default",
        slots: [
          {
            slot: "body",
            attachments: [
              {
                id: "body.art",
                name: "Body",
                pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
                kind: { kind: "image", asset: "sheet", region: null, size: { x: 4, y: 2 } },
              },
              {
                id: "body.link",
                name: "Body link",
                pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
                kind: { kind: "linked_mesh", source: "body.art", asset: "sheet", region: null },
              },
            ],
          },
          { slot: "arm_l", attachments: [] },
          { slot: "leg_l", attachments: [] },
        ],
      },
    ],
    default_skin: "default",
    constraints: [],
    layers: [{ id: "main", name: "Main", visible: true, locked: false }],
    masks: [],
    clips: [],
    poses: [],
  };
}

test("a separate PNG samples its whole source from a source-pixel pivot", () => {
  const placement = {
    source: { width: 80, height: 40 },
    pivot: { x: 40, y: 20 },
    turns: 0,
    scale: defaultScale(40),
    region: null,
  };
  assert.equal(placementProblem(placement), null);
  assert.deepEqual(placementGeometry(placement), {
    size: { x: 2, y: 1 },
    offset: { x: 0, y: 0 },
    rotation_rad: 0,
  });
  const planned = placementCommand({
    ...placement,
    slot: "body",
    attachment: "body.art",
  });
  assert.deepEqual(planned, {
    command: {
      type: "set_image_attachment_placement",
      slot: "body",
      attachment: "body.art",
      region: null,
      source: [80, 40],
      pivot: [40, 20],
      turns: 0,
      scale: 0.025,
    },
  });
});

test("a turned, trimmed cell keeps the untrimmed pivot offset", () => {
  const placement = {
    source: { width: 6, height: 8 },
    pivot: { x: 1, y: 2 },
    turns: 90,
    scale: 1,
    region: [0, 0, 4, 6],
  };
  assert.equal(placementProblem(placement), null);
  // A quarter turn cuts the page cell from the swapped source extent.
  assert.deepEqual(sourceExtent(placement.source, 90), { width: 8, height: 6 });
  const geometry = placementGeometry(placement);
  assert.deepEqual(geometry.size, { x: 4, y: 6 });
  assert.deepEqual(geometry.offset, { x: 2, y: -2 });
  assert.equal(geometry.rotation_rad, Math.PI / 2);
  // The offset uses the untrimmed source centre, never the visible cell.
  const trimmed = placementGeometry({ ...placement, region: [1, 1, 3, 3] });
  assert.deepEqual(trimmed.offset, geometry.offset);
});

test("the store refusals are reported before a write", () => {
  const ok = {
    source: { width: 8, height: 8 },
    pivot: { x: 4, y: 4 },
    turns: 0,
    scale: 1,
    region: null,
  };
  assert.equal(placementProblem(ok), null);
  assert.match(placementProblem({ ...ok, source: { width: 0, height: 8 } }), /positive whole pixels/);
  assert.match(placementProblem({ ...ok, source: { width: 8.5, height: 8 } }), /positive whole pixels/);
  assert.match(placementProblem({ ...ok, scale: 0 }), /greater than zero/);
  assert.match(placementProblem({ ...ok, pivot: { x: Number.NaN, y: 4 } }), /finite point/);
  assert.match(placementProblem({ ...ok, turns: 45 }), /whole clockwise quarter/);
  assert.match(placementProblem({ ...ok, region: [0, 0, 0, 4] }), /greater than zero/);
  assert.match(placementProblem({ ...ok, region: [0, 0, 9, 4] }), /does not fit/);
  // A quarter turn makes a 4x6 cell fit a 6x4 turned source.
  assert.match(
    placementProblem({ ...ok, source: { width: 4, height: 6 }, turns: 0, region: [0, 0, 5, 5] }),
    /does not fit/,
  );
  assert.equal(
    placementProblem({ ...ok, source: { width: 4, height: 6 }, turns: 90, region: [0, 0, 5, 4] }),
    null,
  );
  // The same refusal is printed in the panel's own language.
  assert.match(
    placementProblem({ ...ok, region: [0, 0, 9, 4] }, "ru"),
    /не помещается в источник 8x8/,
  );
  assert.doesNotMatch(
    placementProblem({ ...ok, region: [0, 0, 9, 4] }, "ru"),
    /does not fit/,
  );
});

test("creating a placed attachment derives the pivot object and size", () => {
  const planned = createPlacedCommand({
    slot: "hand",
    id: "hand.part",
    name: "Hand part",
    asset: "parts",
    source: { width: 40, height: 20 },
    pivot: { x: 10, y: 5 },
    turns: 180,
    scale: 0.5,
    region: [0, 0, 20, 10],
  });
  assert.deepEqual(planned, {
    command: {
      type: "create_image_attachment",
      slot: "hand",
      id: "hand.part",
      name: "Hand part",
      asset: "parts",
      region: [0, 0, 20, 10],
      pivot: { offset: { x: 5, y: -2.5 }, rotation_rad: Math.PI },
      size: { x: 10, y: 5 },
    },
  });
});

test("turns and pivots round-trip", () => {
  assert.equal(wrapTurns(450), 90);
  assert.equal(wrapTurns(-90), 270);
  assert.equal(turnsOf(Math.PI / 2), 90);
  assert.equal(turnsOf(-Math.PI / 2), 270);
  assert.equal(turnsOf(0.01), 0);
  const source = { width: 12, height: 8 };
  const offset = { x: -3, y: 2 };
  const pivot = pivotOf(offset, source, 2);
  assert.deepEqual(pivot, { x: 7.5, y: 5 });
  const geometry = placementGeometry({
    source,
    pivot,
    turns: 0,
    scale: 2,
    region: null,
  });
  assert.deepEqual(geometry.offset, offset);
});

test("draw order is dense, total and clamped at the ends", () => {
  const doc = document();
  assert.deepEqual(slotOrder(doc), ["arm_l", "body", "leg_l", "hand"]);
  assert.deepEqual(reorderSlots(doc, "body", -1), ["body", "arm_l", "leg_l", "hand"]);
  assert.deepEqual(reorderSlots(doc, "body", 1), ["arm_l", "leg_l", "body", "hand"]);
  assert.equal(reorderSlots(doc, "arm_l", -1), null);
  assert.equal(reorderSlots(doc, "hand", 1), null);
  assert.equal(reorderSlots(doc, "missing", 1), null);
  assert.match(drawOrderProblem(doc, ["arm_l", "body", "leg_l"]), /hand is missing/);
  assert.match(drawOrderProblem(doc, ["arm_l", "arm_l", "body", "hand"]), /named twice/);
  assert.match(drawOrderProblem(doc, ["arm_l", "body", "leg_l", "ghost"]), /Unknown slot ghost/);
  assert.match(
    drawOrderProblem(doc, ["arm_l", "body", "leg_l", "ghost"], "ru"),
    /Неизвестный слот ghost/,
  );
  assert.deepEqual(drawOrderCommand(doc, ["body", "arm_l", "hand", "leg_l"]), {
    command: {
      type: "set_slot_draw_order",
      order: ["body", "arm_l", "hand", "leg_l"],
    },
  });
});

test("slot reassignment mirrors the store refusals", () => {
  const doc = document();
  // The link test below needs a source, so start from a document without one.
  doc.skins[0].slots[0].attachments = doc.skins[0].slots[0].attachments.filter(
    (entry) => entry.id !== "body.link",
  );
  // A slot default protects its own attachment; clear it for the happy path.
  doc.slots[0].default_attachment = null;
  doc.slots[2].default_attachment = null;
  assert.equal(reassignProblem(doc, "body", "body.art", "hand"), null);
  assert.match(reassignProblem(doc, "ghost", "body.art", "hand"), /Unknown slot ghost/);
  assert.match(reassignProblem(doc, "body", "body.art", "ghost"), /Unknown slot ghost/);
  assert.match(reassignProblem(doc, "body", "body.art", "body"), /already lives/);
  assert.match(reassignProblem(doc, "body", "ghost", "hand"), /Unknown attachment ghost/);
  assert.match(reassignProblem(doc, "hand", "body.art", "leg_l"), /belongs to slot body/);
  // A linked mesh cannot move, and its source stays protected too.
  const linked = structuredClone(doc);
  linked.skins[0].slots[0].attachments.push({
    id: "body.link",
    name: "Body link",
    pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
    kind: { kind: "linked_mesh", source: "body.art", asset: "sheet", region: null },
  });
  assert.match(reassignProblem(linked, "body", "body.link", "hand"), /linked mesh/);
  assert.match(reassignProblem(linked, "body", "body.art", "hand"), /source of linked mesh/);
  // A slot default protects its own attachment.
  const guarded = structuredClone(doc);
  guarded.slots[2].default_attachment = "body.art";
  assert.match(reassignProblem(guarded, "body", "body.art", "arm_l"), /defaults to attachment body.art/);
  assert.match(
    reassignProblem(guarded, "body", "body.art", "arm_l", "ru"),
    /Слот body по умолчанию содержит вложение body\.art/,
  );
  assert.doesNotMatch(
    reassignProblem(guarded, "body", "body.art", "arm_l", "ru"),
    /defaults to attachment/,
  );
  const conflict = structuredClone(doc);
  conflict.skins[0].slots[1].attachments.push({
    id: "body.art",
    name: "Copy",
    pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
    kind: { kind: "image", asset: "sheet", region: null, size: { x: 1, y: 1 } },
  });
  assert.match(reassignProblem(conflict, "body", "body.art", "arm_l"), /already exists/);
  assert.deepEqual(reassignCommand(doc, "body", "body.art", "hand"), {
    command: {
      type: "set_attachment_slot",
      slot: "body",
      attachment: "body.art",
      target_slot: "hand",
    },
  });
});

test("new attachment ids are unique and hold their slot", () => {
  const doc = document();
  assert.equal(nextAttachmentId(doc, "hand", "parts"), "hand.parts");
  doc.skins[0].slots[0].attachments.push({
    id: "hand.parts",
    name: "Taken",
    pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
    kind: { kind: "image", asset: "parts", region: null, size: { x: 1, y: 1 } },
  });
  assert.equal(nextAttachmentId(doc, "hand", "parts"), "hand.parts.2");
  assert.equal(slotHolding(doc, "default", "body.art")?.id, "body");
  assert.equal(slotHolding(doc, "missing", "body.art"), null);
});

test("a pivot edit sends one attachment command and touches no pose data", () => {
  const planned = placementCommand({
    slot: "body",
    attachment: "body.art",
    source: { width: 8, height: 8 },
    pivot: { x: 2, y: 6 },
    turns: 0,
    scale: 1,
    region: null,
  });
  assert.equal("problem" in planned, false);
  assert.deepEqual(Object.keys(planned.command).sort(), [
    "attachment",
    "pivot",
    "region",
    "scale",
    "slot",
    "source",
    "turns",
    "type",
  ]);
});

test("the panel opens on the current slot and existing attachment", () => {
  const doc = document();
  const order = slotOrder(doc);
  assert.deepEqual(currentSelection(doc, "default", order), {
    slot: "body",
    attachment: "body.art",
  });
  assert.deepEqual(currentSelection(doc, "default", ["arm_l", "body"]), {
    slot: "body",
    attachment: "body.art",
  });
  assert.deepEqual(currentSelection(doc, "default", ["arm_l"]), {
    slot: "arm_l",
    attachment: "",
  });
});

test("the preview pivot follows the crop and quarter turns", () => {
  const crop = { x: 8, y: 4, width: 24, height: 20 };
  assert.deepEqual(previewPivot({ x: 20, y: 14 }, crop, 0), {
    x: 12,
    y: 10,
    width: 24,
    height: 20,
    inside: true,
  });
  assert.deepEqual(previewPivot({ x: 20, y: 14 }, crop, 90), {
    x: 10,
    y: 12,
    width: 20,
    height: 24,
    inside: true,
  });
  assert.deepEqual(previewPivot({ x: 20, y: 14 }, crop, 180), {
    x: 12,
    y: 10,
    width: 24,
    height: 20,
    inside: true,
  });
  assert.equal(previewPivot({ x: 80, y: 14 }, crop, 0).inside, false);
});
