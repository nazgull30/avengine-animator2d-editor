// Atlas region authoring plans, headlessly: drawing and adjusting rectangles,
// crop planning, asset renames, and packed-metadata parsing with an import
// preview that names every invalid entry.
//
//   node --test tests/atlas-authoring-plan.mjs
//
// `src/projectUi/atlasAuthoring.ts` imports neither the DOM nor React (only
// types), so it is transpiled to a temporary ESM copy and asserted directly.
// The records here mirror what the schema crate validates, including a version
// 1 record with no `source`, `trim` or `rotated` members.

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

async function loadAuthoring() {
  const source = await readFile(
    join(editor, "src/projectUi/atlasAuthoring.ts"),
    "utf8",
  );
  const out = ts.transpileModule(source, {
    fileName: "atlasAuthoring.ts",
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  }).outputText;
  const dir = await mkdtemp(join(tmpdir(), "atlas-authoring-"));
  process.once("exit", () => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "atlasAuthoring.mjs");
  await writeFile(file, out);
  return import(pathToFileURL(file).href);
}

const authoring = await loadAuthoring();
const {
  adjustCommand,
  cropCommand,
  densitySize,
  drawCommand,
  handlePoints,
  hitRegion,
  importCommand,
  importPlan,
  isIdentifier,
  moveRegion,
  parseAtlasMetadata,
  rectFromPoints,
  rectInside,
  rectProblem,
  regionOf,
  renameCommand,
  resizeRegion,
  setLockedAttachmentsCommand,
  toggleAttachmentLock,
} = authoring;

const page = { width: 64, height: 48 };

/** A version 1 record: no source, trim or rotated members anywhere. */
const legacyRecord = {
  format: "avengine.texture-atlas",
  version: 1,
  image: "hero.atlas.png",
  size: { width: 64, height: 48 },
  padding: 1,
  regions: [
    { asset: "body", path: "parts/body.png", x: 0, y: 0, width: 10, height: 12 },
    { asset: "arm", path: "parts/arm.png", x: 12, y: 0, width: 6, height: 8 },
  ],
};

/**
 * A version 2 record that trims and rotates: `rotated: 90` swaps the cell
 * extents and the trim lives in untrimmed source pixels.
 */
const packedRecord = {
  format: "avengine.texture-atlas",
  version: 2,
  image: "hero.atlas.png",
  size: { width: 64, height: 48 },
  padding: 1,
  regions: [
    {
      asset: "body",
      path: "parts/body.png",
      x: 0,
      y: 0,
      width: 10,
      height: 12,
      source: { width: 10, height: 12 },
      trim: { x: 1, y: 2, width: 8, height: 9 },
      rotated: 0,
      pivot: { x: 4, y: 5 },
    },
    {
      asset: "arm",
      path: "parts/arm.png",
      x: 14,
      y: 0,
      width: 8,
      height: 6,
      source: { width: 6, height: 8 },
      trim: { x: 1, y: 1, width: 4, height: 6 },
      rotated: 90,
      pivot: { x: 2, y: 3 },
    },
  ],
};

const target = {
  sheet: "hero",
  sheetPath: "hero.atlas.png",
  skin: "default",
  slot: "body_slot",
  attachments: [],
};

test("drawing keeps whole pixels inside the page", () => {
  assert.deepEqual(
    rectFromPoints({ x: 10.4, y: 4.6 }, { x: 2.2, y: 20.9 }, page),
    { x: 2, y: 5, width: 8, height: 16 },
  );
  // A drag that leaves the page is clipped, not rejected.
  assert.deepEqual(
    rectFromPoints({ x: 40, y: 20 }, { x: 200, y: 120 }, page),
    { x: 40, y: 20, width: 24, height: 28 },
  );
  // A zero-area drag still produces the minimum rectangle.
  assert.deepEqual(rectFromPoints({ x: 5, y: 5 }, { x: 5, y: 5 }, page), {
    x: 5,
    y: 5,
    width: 1,
    height: 1,
  });
  assert.equal(rectInside({ x: 0, y: 0, width: 64, height: 48 }, page), true);
  assert.equal(rectInside({ x: 60, y: 0, width: 8, height: 8 }, page), false);
  assert.equal(
    rectProblem({ x: 60, y: 0, width: 8, height: 8 }, page),
    "outside",
  );
  assert.equal(rectProblem({ x: 1, y: 1, width: 0, height: 4 }, page), "empty");
  assert.equal(rectProblem({ x: 1, y: 1, width: 4, height: 4 }, page), null);
});

test("moving and resizing one rectangle never leaves the page", () => {
  const rect = { x: 10, y: 10, width: 20, height: 10 };
  assert.deepEqual(moveRegion(rect, -100, 4, page), {
    x: 0,
    y: 14,
    width: 20,
    height: 10,
  });
  // An east drag grows the right edge and leaves the left one alone.
  assert.deepEqual(resizeRegion(rect, "e", 8, 0, page), {
    x: 10,
    y: 10,
    width: 28,
    height: 10,
  });
  // A north-west drag moves both left and top edges.
  assert.deepEqual(resizeRegion(rect, "nw", 4, 2, page), {
    x: 14,
    y: 12,
    width: 16,
    height: 8,
  });
  // Crossing the opposite edge is clamped to the minimum extent.
  assert.deepEqual(resizeRegion(rect, "w", 200, 0, page), {
    x: 29,
    y: 10,
    width: 1,
    height: 10,
  });
  // Resizing past the page stops at the page edge.
  assert.deepEqual(resizeRegion(rect, "se", 400, 400, page), {
    x: 10,
    y: 10,
    width: 54,
    height: 38,
  });
});

test("handles are hit in page pixels, corners first", () => {
  const rect = { x: 10, y: 10, width: 20, height: 10 };
  assert.equal(handlePoints(rect).length, 8);
  assert.equal(hitRegion(rect, { x: 10, y: 10 }, 3), "nw");
  assert.equal(hitRegion(rect, { x: 30, y: 15 }, 3), "e");
  assert.equal(hitRegion(rect, { x: 20, y: 15 }, 3), "move");
  assert.equal(hitRegion(rect, { x: 40, y: 15 }, 3), null);
  // A corner wins over the edge it shares when both are within reach.
  assert.equal(hitRegion(rect, { x: 29.5, y: 9.5 }, 2), "ne");
});

test("a legacy version 1 record parses with no issues", () => {
  const { metadata, issues } = parseAtlasMetadata(JSON.stringify(legacyRecord));
  assert.deepEqual(issues, []);
  assert.ok(metadata);
  const plan = importPlan(metadata, target);
  assert.equal(plan.ready, true);
  assert.deepEqual(
    plan.rows.map((row) => [row.asset, row.status, row.rotated, row.trim]),
    [
      ["body", "create", 0, null],
      ["arm", "create", 0, null],
    ],
  );
  // Version 1 names no source, so the cell is the source.
  assert.deepEqual(plan.rows[0].cell, { x: 0, y: 0, width: 10, height: 12 });
  assert.deepEqual(
    plan.placements.map((placement) => placement.attachment),
    ["body_slot.body", "body_slot.arm"],
  );
});

test("a packed record keeps trim, rotation and pivot on the way back", () => {
  const { metadata, issues } = parseAtlasMetadata(JSON.stringify(packedRecord));
  assert.deepEqual(issues, []);
  const plan = importPlan(metadata, target);
  assert.equal(plan.ready, true);
  assert.deepEqual(
    plan.rows.map((row) => [row.asset, row.rotated, row.trim]),
    [
      ["body", 0, { x: 1, y: 2, width: 8, height: 9 }],
      ["arm", 90, { x: 1, y: 1, width: 4, height: 6 }],
    ],
  );
  const command = importCommand(metadata, target, plan);
  assert.equal(command.type, "import_atlas_metadata");
  assert.equal(command.sheet, "hero");
  assert.equal(command.sheet_path, "hero.atlas.png");
  // The whole record travels unchanged: nothing resolves trim or rotation here.
  assert.deepEqual(command.atlas, packedRecord);
  assert.deepEqual(command.placements, [
    { attachment: "body_slot.body", name: "body", slot: "body_slot", asset: "body" },
    { attachment: "body_slot.arm", name: "arm", slot: "body_slot", asset: "arm" },
  ]);
});

test("existing attachments are updated in place and new ones get free ids", () => {
  const { metadata } = parseAtlasMetadata(JSON.stringify(packedRecord));
  assert.ok(metadata);
  const plan = importPlan(metadata, {
    ...target,
    attachments: [
      { id: "body_image", name: "Body Image", kind: "image", asset: "body" },
      { id: "body_slot.arm", name: "Taken", kind: "image", asset: "other" },
    ],
  });
  assert.deepEqual(
    plan.rows.map((row) => [row.asset, row.status, row.attachment, row.name]),
    [
      ["body", "update", "body_image", "Body Image"],
      ["arm", "create", "body_slot.arm.2", "arm"],
    ],
  );
  assert.equal(plan.ready, true);
});

test("a locked attachment is never planned for an update", () => {
  const { metadata } = parseAtlasMetadata(JSON.stringify(packedRecord));
  assert.ok(metadata);
  const plan = importPlan(metadata, {
    ...target,
    attachments: [
      { id: "body_image", name: "Body Image", kind: "image", asset: "body" },
    ],
    locked: ["body_image"],
  });
  assert.equal(plan.ready, false);
  const row = plan.rows.find((entry) => entry.asset === "body");
  assert.equal(row.status, "invalid");
  assert.match(row.reason, /body_image is locked/);
  // The unlocked region of the same sheet still plans, so a lock is narrow.
  assert.deepEqual(
    plan.placements.map((placement) => placement.attachment),
    ["body_slot.arm"],
  );
});

test("an assets[] declaration with no region stays unplaced and gets no attachment", () => {
  const record = {
    ...legacyRecord,
    assets: [
      { asset: "cape", path: "parts/cape.png", note: "a member this reader does not model" },
      // A page-level echo of a region is not a second declaration.
      { asset: "body" },
    ],
  };
  const { metadata, issues } = parseAtlasMetadata(JSON.stringify(record));
  assert.ok(metadata);
  assert.deepEqual(issues, []);
  const plan = importPlan(metadata, target);
  assert.equal(plan.ready, true);
  assert.equal(plan.unplaced, 1);
  const cape = plan.rows.find((row) => row.asset === "cape");
  assert.equal(cape.status, "unplaced");
  // An unplaced row names no attachment and no rectangle, so no dummy is bound.
  assert.equal(cape.attachment, "");
  assert.equal(cape.cell, null);
  assert.equal(plan.rows.filter((row) => row.asset === "body").length, 1);
  assert.deepEqual(
    plan.placements.map((placement) => placement.attachment),
    ["body_slot.body", "body_slot.arm"],
  );
  // The whole record, unknown members and all, is what the command carries.
  assert.deepEqual(importCommand(metadata, target, plan).atlas, record);
});

test("a locked texture refuses a region before any attachment is invented", () => {
  const { metadata } = parseAtlasMetadata(JSON.stringify(legacyRecord));
  assert.ok(metadata);
  const plan = importPlan(metadata, { ...target, lockedAssets: ["arm"] });
  assert.equal(plan.ready, false);
  const arm = plan.rows.find((row) => row.asset === "arm");
  assert.equal(arm.status, "invalid");
  assert.match(arm.reason, /texture arm is locked/);
  assert.equal(arm.attachment, "body_slot.arm");
  // The unlocked region of the same sheet still plans, so the lock is narrow.
  assert.deepEqual(
    plan.placements.map((placement) => placement.attachment),
    ["body_slot.body"],
  );
  // An existing attachment of a locked texture is refused as well; the lock
  // covers unused declarations, not only the ids the import would rewrite.
  const existing = importPlan(metadata, {
    ...target,
    attachments: [
      { id: "arm_image", name: "Arm Image", kind: "image", asset: "arm" },
    ],
    lockedAssets: ["arm"],
  });
  const update = existing.rows.find((row) => row.asset === "arm");
  assert.equal(update.status, "invalid");
  assert.equal(update.attachment, "arm_image");
  assert.match(update.reason, /texture arm is locked/);
});

test("invalid entries are listed, refused, and block the import", () => {
  const cases = [
    [
      "region out of bounds",
      { ...legacyRecord, regions: [{ asset: "body", x: 60, y: 0, width: 8, height: 8 }] },
      "region_out_of_bounds",
    ],
    [
      "duplicate asset",
      {
        ...legacyRecord,
        regions: [
          { asset: "body", x: 0, y: 0, width: 4, height: 4 },
          { asset: "body", x: 8, y: 0, width: 4, height: 4 },
        ],
      },
      "duplicate_asset",
    ],
    [
      "rotated cell mismatch",
      {
        ...packedRecord,
        regions: [
          {
            asset: "arm",
            x: 0,
            y: 0,
            width: 6,
            height: 8,
            source: { width: 6, height: 8 },
            rotated: 90,
          },
        ],
      },
      "rotated_dimensions",
    ],
    [
      "trim outside the source",
      {
        ...packedRecord,
        regions: [
          {
            asset: "body",
            x: 0,
            y: 0,
            width: 10,
            height: 12,
            trim: { x: 4, y: 4, width: 20, height: 20 },
          },
        ],
      },
      "trim_out_of_bounds",
    ],
    ["unsupported version", { ...legacyRecord, version: 9 }, "unsupported_version"],
    ["unknown format", { ...legacyRecord, format: "something.else" }, "invalid_record"],
    [
      "asset id grammar",
      { ...legacyRecord, regions: [{ asset: "1bad id", x: 0, y: 0, width: 2, height: 2 }] },
      "invalid_record",
    ],
  ];
  for (const [label, record, code] of cases) {
    const { metadata, issues } = parseAtlasMetadata(JSON.stringify(record));
    assert.ok(
      issues.some((issue) => issue.code === code),
      `${label}: expected ${code}, got ${issues.map((issue) => issue.code).join(",")}`,
    );
    if (metadata) {
      const plan = importPlan(metadata, target, issues);
      assert.equal(plan.ready, false, `${label}: the plan stays unready`);
      assert.ok(
        plan.rows.some((row) => row.status === "invalid"),
        `${label}: an invalid row is listed`,
      );
      // A refused region is never placed, so the atomic command cannot fail.
      assert.equal(
        plan.placements.length,
        plan.rows.filter((row) => row.status !== "invalid").length,
      );
    }
  }
  const broken = parseAtlasMetadata("{not json");
  assert.equal(broken.metadata, null);
  assert.equal(broken.issues[0].code, "invalid_json");
});

test("crop planning refuses what the store refuses", () => {
  const current = { x: 8, y: 8, width: 24, height: 16 };
  const ok = cropCommand({
    slot: "hand",
    attachment: "hand.left",
    crop: { x: 10, y: 10, width: 10, height: 8 },
    current,
    kind: "image",
  });
  assert.deepEqual(ok.command, {
    type: "crop_image_attachment_region",
    slot: "hand",
    attachment: "hand.left",
    region: [10, 10, 10, 8],
  });
  const whole = cropCommand({
    slot: "hand",
    attachment: "hand.left",
    crop: { x: 0, y: 0, width: 4, height: 4 },
    current: null,
    kind: "image",
  });
  assert.match(whole.problem, /whole image/);
  const outside = cropCommand({
    slot: "hand",
    attachment: "hand.left",
    crop: { x: 4, y: 4, width: 10, height: 8 },
    current,
    kind: "image",
  });
  assert.match(outside.problem, /inside the current region/);
  const unchanged = cropCommand({
    slot: "hand",
    attachment: "hand.left",
    crop: current,
    current,
    kind: "image",
  });
  assert.match(unchanged.problem, /nothing changes/);
  const mesh = cropCommand({
    slot: "hand",
    attachment: "hand.torso",
    crop: { x: 9, y: 9, width: 4, height: 4 },
    current,
    kind: "mesh",
  });
  assert.match(mesh.problem, /Only image attachments/);
});

test("adjusting a region keeps the pivot, so rotation survives", () => {
  const command = adjustCommand({
    slot: "hand",
    attachment: "hand.left",
    rect: { x: 8, y: 8, width: 30, height: 20 },
    size: densitySize(
      { x: 8, y: 8, width: 30, height: 20 },
      {
        region: { x: 8, y: 8, width: 24, height: 16 },
        size: { x: 12, y: 8 },
      },
    ),
  });
  assert.deepEqual(command, {
    type: "set_image_attachment_region",
    slot: "hand",
    attachment: "hand.left",
    region: { type: "region", region: [8, 8, 30, 20] },
    size: { x: 15, y: 10 },
  });
  assert.equal("pivot" in command, false);
});

test("locking one attachment narrows the list and never clears others", () => {
  assert.deepEqual(
    setLockedAttachmentsCommand(["body_image", "body_slot.body_part"]),
    {
      type: "set_locked_attachments",
      attachments: ["body_image", "body_slot.body_part"],
    },
  );
  assert.deepEqual(toggleAttachmentLock(["body_image"], "body_slot.body"), [
    "body_image",
    "body_slot.body",
  ]);
  assert.deepEqual(
    toggleAttachmentLock(["body_image", "body_slot.body"], "body_image"),
    ["body_slot.body"],
  );
  // Locking twice is idempotent: the list is a set of ids, not a history.
  const once = toggleAttachmentLock([], "body_slot.body");
  assert.deepEqual(toggleAttachmentLock(once.filter((id) => id !== "body_slot.body"), "body_slot.body"), once);
});

test("renaming refuses a taken or malformed id before writing", () => {
  const taken = renameCommand("body", "head", ["body", "head"]);
  assert.match(taken.problem, /already an asset/);
  const same = renameCommand("body", "body", ["body"]);
  assert.match(same.problem, /current one/);
  const grammar = renameCommand("body", "9body", ["body"]);
  assert.match(grammar.problem, /id grammar/);
  const ok = renameCommand("body", "torso", ["body"]);
  assert.deepEqual(ok.command, {
    type: "rename_asset",
    from: "body",
    to: "torso",
  });
  assert.equal(isIdentifier("slot.name:2-x_y"), true);
  assert.equal(isIdentifier("9slot"), false);
});

test("a drawn rectangle becomes one create command", () => {
  const command = drawCommand({
    slot: "hand",
    asset: "sheet",
    attachment: "hand.sheet",
    rect: { x: 4, y: 6, width: 10, height: 12 },
    size: { x: 5, y: 6 },
  });
  assert.deepEqual(command, {
    type: "create_image_attachment",
    slot: "hand",
    id: "hand.sheet",
    name: "hand.sheet",
    asset: "sheet",
    region: [4, 6, 10, 12],
    pivot: null,
    size: { x: 5, y: 6 },
  });
  assert.deepEqual(regionOf({ x: 1, y: 2, width: 3, height: 4 }), [1, 2, 3, 4]);
});
