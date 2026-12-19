//! Authoring checks for `animator_atlas` `apply` over one project root.
//!
//! The tool is composed exactly as the standalone server composes it, over a
//! real WebAssembly store and one opt-in filesystem root, so every case runs the
//! shared Rust command layer, the revision check and the record writer. One
//! extra case speaks the real stdio transport so the advertised surface is
//! exercised end to end and not only in process.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeAtlas } from "../atlas.mjs";
import { encodePng } from "../image-labels.mjs";
import { composeProject } from "../project.mjs";
import { composeScope } from "../scope.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const server = join(here, "..", "server.mjs");

const bodyOf = (result) => JSON.parse(result.content[0].text);
const SHEET = "atlas/hero.png";
const RECORD = "atlas/hero.json";
const PACKED = "atlas/packed.json";

/** One blank RGBA sheet of the fixture size. */
function blank(width, height) {
  return {
    width,
    height,
    pixels: Buffer.alloc(width * height * 4),
  };
}

/** One small document with two slots, one image attachment and a texture map. */
function document() {
  const identity = {
    translation: { x: 0, y: 0 },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  };
  return {
    schema_version: 1,
    name: "Atlas authoring",
    units: { pixels_per_unit: 1 },
    skeleton: {
      nodes: [
        {
          id: "root",
          name: "Root",
          parent: null,
          rest: identity,
          local: identity,
          length: null,
        },
      ],
    },
    slots: [
      {
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: "body_image",
        draw_order: 0,
      },
      {
        id: "extra",
        name: "Extra",
        bone: "root",
        layer: "base",
        default_attachment: null,
        draw_order: 1,
      },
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
                id: "body_image",
                name: "Body",
                pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
                kind: {
                  kind: "image",
                  asset: "hero",
                  region: [0, 0, 16, 16],
                  size: { x: 16, y: 16 },
                },
              },
            ],
          },
          { slot: "extra", attachments: [] },
        ],
      },
    ],
    default_skin: "default",
    constraints: [],
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
    masks: [],
    clips: [
      {
        id: "hold",
        name: "Hold",
        duration_s: 1,
        looping: false,
        mask: null,
        transform_tracks: [],
        attachment_tracks: [],
        draw_order_tracks: [],
        events: [],
      },
    ],
    poses: [],
    segment_masses: [],
    contact_points: [],
    textures: { hero: SHEET },
  };
}

/** The fixture record: a plain region, a trim, a quarter turn and a pivot. */
function heroRecord() {
  return {
    format: "avengine.texture-atlas",
    version: 2,
    image: "hero.png",
    size: { width: 64, height: 32 },
    padding: 1,
    regions: [
      {
        asset: "arm.L",
        x: 0,
        y: 0,
        width: 16,
        height: 16,
        source: { width: 16, height: 16 },
        note: "a member this reader does not model",
      },
      {
        asset: "leg.R",
        x: 16,
        y: 0,
        width: 16,
        height: 16,
        source: { width: 16, height: 16 },
        trim: { x: 4, y: 4, width: 8, height: 8 },
      },
      {
        asset: "torch",
        path: "parts/torch.png",
        x: 32,
        y: 0,
        width: 12,
        height: 10,
        source: { width: 10, height: 12 },
        rotated: 90,
      },
      {
        asset: "cape",
        x: 44,
        y: 8,
        width: 12,
        height: 12,
        source: { width: 12, height: 12 },
        pivot: { x: 2, y: 10 },
      },
    ],
  };
}

/** A version 1 packed record, as the legacy planner writes it. */
function legacyRecord() {
  return {
    format: "avengine.texture-atlas",
    version: 1,
    image: "hero.png",
    size: { width: 64, height: 32 },
    regions: [
      { asset: "arm.L", x: 0, y: 0, width: 16, height: 16 },
      { asset: "legacy.leg", x: 16, y: 0, width: 8, height: 8 },
    ],
  };
}

/** A packed record used by the `import` change. */
function packedRecord() {
  return {
    format: "avengine.texture-atlas",
    version: 2,
    image: "hero.png",
    size: { width: 64, height: 32 },
    padding: 1,
    regions: [
      { asset: "arm.L", x: 0, y: 0, width: 16, height: 16, source: { width: 16, height: 16 } },
      { asset: "new.leg", x: 16, y: 0, width: 8, height: 8, source: { width: 8, height: 8 } },
    ],
  };
}

let root;
let env;

async function writeFixtures(below = root) {
  await mkdir(join(below, "atlas"), { recursive: true });
  await writeFile(join(below, SHEET), encodePng(blank(64, 32)));
  await writeFile(join(below, RECORD), `${JSON.stringify(heroRecord(), null, 2)}\n`);
  await writeFile(join(below, PACKED), `${JSON.stringify(packedRecord(), null, 2)}\n`);
  await writeFile(
    join(below, "atlas/legacy.json"),
    `${JSON.stringify(legacyRecord(), null, 2)}\n`,
  );
  await writeFile(join(below, "animator.json"), JSON.stringify(document(), null, 2));
}

/** One composed atlas tool over a fresh standalone store. */
async function atlasTools() {
  const store = await createStandalone();
  const withProject = composeProject(store, { mode: "standalone", env });
  return composeAtlas(withProject, { mode: "standalone", env });
}

/** Open the fixture document, returning the tool surface and its revision. */
async function openProject(tools) {
  const opened = bodyOf(
    await tools.call("animator_project", { operation: "open", path: "animator.json" }),
  );
  assert.equal(opened.ok, true, JSON.stringify(opened));
  return opened.revision;
}

/** One attachment of the current store snapshot, or undefined. */
async function attachmentOf(tools, id) {
  const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
  assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
  for (const skin of snapshot.document.skins) {
    for (const slot of skin.slots) {
      for (const attachment of slot.attachments) {
        if (attachment.id === id) return { slot: slot.slot, skin: skin.id, attachment };
      }
    }
  }
  return undefined;
}

const readRecord = async () => JSON.parse(await readFile(join(root, RECORD), "utf8"));

/** SHA-256 of one buffer, lowercase hex, as the tool reports it. */
const digestOf = (bytes) => createHash("sha256").update(bytes).digest("hex");

describe("animator_atlas apply", () => {
  before(async () => {
    root = await mkdtemp(join(tmpdir(), "animator-atlas-apply-"));
    env = { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root };
  });

  beforeEach(async () => {
    await writeFixtures();
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("preview reports the record and document plan without writing either", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const before = await readFile(join(root, RECORD));

    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        preview: true,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );

    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.preview, true);
    assert.equal(reply.applied, false);
    assert.equal(reply.record.written, false);
    assert.equal(reply.record.count_before, 4);
    assert.equal(reply.record.count_after, 4);
    assert.deepEqual(reply.record.changed, [{ asset: "leg.R", fields: ["trim"] }]);
    assert.deepEqual(reply.changes, [
      {
        index: 0,
        kind: "crop",
        result: "cropped leg.R to 2:2 6x6",
      },
    ]);
    // The placement is the visible cell of the crop, centred on the source
    // centre, so the drawn artwork keeps its size and its place.
    assert.deepEqual(reply.placements, [
      {
        attachment: "body_image",
        slot: "body",
        asset: "leg.R",
        region: [18, 2, 6, 6],
        size: { x: 6, y: 6 },
        pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
        rotated: 0,
        trimmed: true,
      },
    ]);
    assert.deepEqual(reply.commands, ["import_atlas_metadata"]);
    assert.equal(reply.document.applied, false);
    assert.ok(reply.document.preview.change_count > 0);
    assert.equal(reply.guard.base_revision, 0);

    assert.deepEqual(await readFile(join(root, RECORD)), before);
    const attachment = await attachmentOf(tools, "body_image");
    assert.deepEqual(attachment.attachment.kind.region, [0, 0, 16, 16]);
  });

  test("apply writes the record atomically and commits one revision", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const original = await readFile(join(root, RECORD));
    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );

    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.applied, true);
    assert.equal(reply.preview, false);
    assert.equal(reply.record.written, true);
    assert.ok(reply.record.bytes > 0);
    assert.match(reply.record.sha256, /^[0-9a-f]{64}$/);
    assert.equal(reply.document.applied, true);
    assert.equal(reply.document.revision, 1);

    const record = await readRecord();
    const leg = record.regions.find((region) => region.asset === "leg.R");
    assert.deepEqual(leg.trim, { x: 2, y: 2, width: 6, height: 6 });
    // Untouched regions keep every member they were read with, including one
    // this reader does not model.
    const arm = record.regions.find((region) => region.asset === "arm.L");
    assert.equal(arm.note, "a member this reader does not model");
    const torch = record.regions.find((region) => region.asset === "torch");
    assert.equal(torch.rotated, 90);
    assert.equal(torch.path, "parts/torch.png");
    assert.deepEqual(record.size, { width: 64, height: 32 });
    assert.equal(record.version, 2);
    assert.deepEqual(
      record.regions.map((region) => region.asset),
      ["arm.L", "cape", "leg.R", "torch"],
    );

    const attachment = await attachmentOf(tools, "body_image");
    assert.deepEqual(attachment.attachment.kind.region, [18, 2, 6, 6]);
    assert.deepEqual(attachment.attachment.kind.size, { x: 6, y: 6 });

    // One atomic batch is one undo step: the store returns the previous region,
    // and the external record returns to the bytes it held before the edit, so
    // the document and the record stay one authored pair.
    const undone = bodyOf(
      await tools.call("animator_undo", { base_revision: reply.document.revision }),
    );
    assert.equal(undone.ok, true, JSON.stringify(undone));
    const restored = await attachmentOf(tools, "body_image");
    assert.deepEqual(restored.attachment.kind.region, [0, 0, 16, 16]);
    assert.deepEqual(await readFile(join(root, RECORD)), original);
    assert.deepEqual(undone.atlas_record, [
      { path: RECORD, restored: true, written: true, bytes: original.length, sha256: digestOf(original) },
    ]);

    // Redo puts the placements and the record bytes back together again.
    const redone = bodyOf(await tools.call("animator_redo", { base_revision: undone.revision }));
    assert.equal(redone.ok, true, JSON.stringify(redone));
    const again = await attachmentOf(tools, "body_image");
    assert.deepEqual(again.attachment.kind.region, [18, 2, 6, 6]);
    const redoneRecord = await readRecord();
    const redoneLeg = redoneRecord.regions.find((region) => region.asset === "leg.R");
    assert.deepEqual(redoneLeg.trim, { x: 2, y: 2, width: 6, height: 6 });
    assert.equal(redone.atlas_record.length, 1);
    assert.equal(redone.atlas_record[0].path, RECORD);
    assert.equal(redone.atlas_record[0].restored, true);
    assert.equal(redone.atlas_record[0].written, true);
    assert.equal(redone.atlas_record[0].sha256, reply.record.sha256);
    assert.ok(redone.atlas_record[0].bytes > 0);
  });

  test("create adds a region and its attachment in one revision", async () => {
    const tools = await atlasTools();
    await openProject(tools);

    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [
          {
            kind: "create",
            asset: "new.prop",
            path: "parts/new.png",
            x: 30,
            y: 20,
            width: 8,
            height: 6,
            source: { width: 6, height: 8 },
            rotated: 90,
          },
        ],
        placements: [{ attachment: "new_prop", slot: "extra", asset: "new.prop", name: "New prop" }],
      }),
    );

    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual(reply.record.added, ["new.prop"]);
    assert.deepEqual(reply.placements[0].region, [30, 20, 8, 6]);
    assert.equal(reply.placements[0].rotated, 90);
    assert.equal(reply.placements[0].pivot.rotation_rad, Math.PI / 2);

    const record = await readRecord();
    const created = record.regions.find((region) => region.asset === "new.prop");
    assert.deepEqual(created, {
      asset: "new.prop",
      path: "parts/new.png",
      x: 30,
      y: 20,
      width: 8,
      height: 6,
      source: { width: 6, height: 8 },
      rotated: 90,
    });

    const attachment = await attachmentOf(tools, "new_prop");
    assert.equal(attachment.slot, "extra");
    assert.deepEqual(attachment.attachment.kind.region, [30, 20, 8, 6]);
    assert.equal(attachment.attachment.kind.kind, "image");
    assert.equal(attachment.attachment.kind.asset, "hero");
  });

  test("adjust clears a pivot and re-derives the cell from a quarter turn", async () => {
    const tools = await atlasTools();
    await openProject(tools);

    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [
          { kind: "adjust", asset: "cape", pivot: null, trim: { x: 2, y: 2, width: 4, height: 4 } },
          { kind: "adjust", asset: "torch", rotated: 0, x: 32, y: 16 },
        ],
        placements: [
          { attachment: "body_image", slot: "body", asset: "cape" },
          { attachment: "torch_image", slot: "extra", asset: "torch", size: { x: 10, y: 12 } },
        ],
      }),
    );

    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual(reply.record.changed, [
      { asset: "cape", fields: ["trim", "pivot"] },
      { asset: "torch", fields: ["y", "width", "height", "rotated"] },
    ]);
    assert.deepEqual(reply.placements[0].region, [46, 10, 4, 4]);
    // The explicit size override is reported beside the resolved one.
    assert.deepEqual(reply.placements[1].size, { x: 10, y: 12 });
    assert.deepEqual(reply.placements[1].region, [32, 16, 10, 12]);

    const record = await readRecord();
    const cape = record.regions.find((region) => region.asset === "cape");
    assert.equal(Object.hasOwn(cape, "pivot"), false, "a cleared pivot is absent, not null");
    assert.deepEqual(cape.trim, { x: 2, y: 2, width: 4, height: 4 });
    const torch = record.regions.find((region) => region.asset === "torch");
    assert.equal(Object.hasOwn(torch, "rotated"), false);
    assert.equal(torch.width, 10);
    assert.equal(torch.height, 12);
    assert.equal(torch.y, 16);

    const attachment = await attachmentOf(tools, "body_image");
    assert.deepEqual(attachment.attachment.kind.region, [46, 10, 4, 4]);
    assert.equal(attachment.attachment.pivot.rotation_rad, 0);
  });

  test("rename moves the region key and, on request, the document asset", async () => {
    const tools = await atlasTools();
    await openProject(tools);

    const regionOnly = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        changes: [{ kind: "rename", from: "leg.R", to: "leg.left" }],
      }),
    );
    assert.equal(regionOnly.ok, true, JSON.stringify(regionOnly));
    assert.deepEqual(regionOnly.commands, []);
    assert.deepEqual(regionOnly.document, {
      base_revision: 0,
      applied: false,
      reason: "no rename was requested and no placement binds an attachment",
    });
    let record = await readRecord();
    assert.deepEqual(
      record.regions.map((region) => region.asset),
      ["arm.L", "cape", "leg.left", "torch"],
    );

    const both = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        changes: [
          { kind: "rename", from: "leg.left", to: "hero", document: false },
          { kind: "rename", from: "hero", to: "hero.v2", document: true },
        ],
      }),
    );
    assert.equal(both.ok, true, JSON.stringify(both));
    assert.deepEqual(both.commands, ["rename_asset"]);
    assert.equal(both.document.applied, true);
    assert.equal(both.document.revision, 1);

    record = await readRecord();
    assert.deepEqual(
      record.regions.map((region) => region.asset),
      ["arm.L", "cape", "hero.v2", "torch"],
    );
    const attachment = await attachmentOf(tools, "body_image");
    assert.equal(attachment.attachment.kind.asset, "hero.v2");
    assert.equal(
      Object.hasOwn(attachment.attachment.kind, "asset") && attachment.attachment.kind.asset,
      "hero.v2",
    );
  });

  test("import replaces the record from a packed sheet and binds its regions", async () => {
    const tools = await atlasTools();
    await openProject(tools);

    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "import", from: PACKED }],
        placements: [
          { attachment: "imported", slot: "extra", asset: "new.leg", name: "Imported" },
        ],
      }),
    );

    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.record.count_after, 2);
    assert.deepEqual(reply.record.removed, ["cape", "leg.R", "torch"]);
    assert.deepEqual(reply.record.added, ["new.leg"]);
    assert.equal(reply.placements[0].region.length, 4);
    assert.deepEqual(reply.placements[0].region, [16, 0, 8, 8]);

    const record = await readRecord();
    assert.deepEqual(record, packedRecord());
    const attachment = await attachmentOf(tools, "imported");
    assert.deepEqual(attachment.attachment.kind.region, [16, 0, 8, 8]);
  });

  test("refusals name the failing change and leave both sides untouched", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const before = await readFile(join(root, RECORD));

    const cases = [
      {
        changes: [{ kind: "create", asset: "arm.L", x: 0, y: 0, width: 4, height: 4 }],
        code: "duplicate_asset",
        message: /changes\[0\] \(create\): .*already declares region arm.L/,
      },
      {
        changes: [{ kind: "crop", asset: "ghost", rect: { x: 0, y: 0, width: 2, height: 2 } }],
        code: "unknown_region",
        message: /changes\[0\] \(crop\): .*declares no region ghost/,
      },
      {
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 4, y: 4, width: 20, height: 8 } }],
        code: "trim_out_of_bounds",
        message: /changes\[0\] \(crop\): .*leaves the 16x16 source/,
      },
      {
        changes: [{ kind: "adjust", asset: "arm.L", x: 60 }],
        code: "region_out_of_bounds",
        message: /changes\[0\] \(adjust\): .*leaves the 64x32 sheet/,
      },
      {
        changes: [{ kind: "create", asset: "bad", x: 0, y: 0, width: 8, height: 8, trim: { x: 0, y: 0, width: 9, height: 6 } }],
        code: "trim_out_of_bounds",
        message: /changes\[0\] \(create\): .*leaves the 8x8 source/,
      },
      {
        changes: [{ kind: "rename", from: "ghost", to: "ghost.2" }],
        code: "unknown_region",
        message: /changes\[0\] \(rename\): .*declares no region ghost/,
      },
      {
        changes: [{ kind: "rename", from: "leg.R", to: "cape" }],
        code: "duplicate_asset",
        message: /changes\[0\] \(rename\): .*already declares region cape/,
      },
    ];
    for (const entry of cases) {
      const reply = bodyOf(
        await tools.call("animator_atlas", {
          operation: "apply",
          path: RECORD,
          base_revision: 0,
          changes: entry.changes,
        }),
      );
      assert.equal(reply.ok, false, JSON.stringify(reply));
      assert.equal(reply.error.code, entry.code);
      assert.match(reply.error.message, entry.message);
      assert.equal(reply.error.change, 0);
    }
    assert.deepEqual(await readFile(join(root, RECORD)), before);
    const attachment = await attachmentOf(tools, "body_image");
    assert.deepEqual(attachment.attachment.kind.region, [0, 0, 16, 16]);
  });

  test("a stale revision and an unmatchable sheet are refused before any write", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const before = await readFile(join(root, RECORD));

    const stale = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 7,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    assert.equal(stale.ok, false, JSON.stringify(stale));
    assert.equal(stale.error.code, "stale_revision");
    assert.equal(stale.error.document.base_revision, 7);
    assert.equal(stale.error.document.actual, 0);
    assert.deepEqual(await readFile(join(root, RECORD)), before);

    await writeFile(join(root, "atlas/small.png"), encodePng(blank(8, 8)));
    await writeFile(
      join(root, RECORD),
      JSON.stringify({ ...heroRecord(), image: "small.png" }, null, 2),
    );
    const mismatch = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 4, height: 4 } }],
      }),
    );
    assert.equal(mismatch.ok, false, JSON.stringify(mismatch));
    assert.equal(mismatch.error.code, "sheet_mismatch");
    assert.deepEqual(mismatch.error.measured, { width: 8, height: 8 });
  });

  test("inputs, placement bindings and bounds are refused with clear codes", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const cases = [
      {
        args: {
          operation: "apply",
          path: RECORD,
          base_revision: null,
          changes: [{ kind: "crop", asset: "leg.R", rect: null }],
        },
        code: "invalid_argument",
        message: /base_revision must be an integer/,
      },
      {
        args: { operation: "apply", path: RECORD, base_revision: 0, changes: [] },
        code: "invalid_argument",
        message: /changes must be a non-empty array/,
      },
      {
        args: {
          operation: "apply",
          path: RECORD,
          base_revision: 0,
          changes: [{ kind: "paint", asset: "leg.R" }],
        },
        code: "invalid_argument",
        message: /kind must be one of create, crop, rename, adjust, import/,
      },
      {
        args: {
          operation: "apply",
          path: RECORD,
          base_revision: 0,
          changes: [{ kind: "adjust", asset: "leg.R" }],
        },
        code: "invalid_argument",
        message: /must change at least one of x, y, source, rotated, trim or pivot/,
      },
      {
        args: {
          operation: "apply",
          path: RECORD,
          base_revision: 0,
          changes: [{ kind: "crop", asset: "leg.R", rect: { x: 0, y: 0, width: 0, height: 2 } }],
        },
        code: "invalid_argument",
        message: /rect\.width must be an integer in 1/,
      },
      {
        args: {
          operation: "apply",
          path: RECORD,
          base_revision: 0,
          changes: [{ kind: "crop", asset: "leg.R", rect: { x: 0, y: 0, width: 2, height: 2 } }],
          placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
        },
        code: "invalid_argument",
        message: /placements need both sheet and skin/,
      },
      {
        args: {
          operation: "apply",
          path: RECORD,
          base_revision: 0,
          sheet: "hero",
          skin: "default",
          changes: [{ kind: "crop", asset: "leg.R", rect: { x: 0, y: 0, width: 2, height: 2 } }],
          placements: [{ attachment: "body_image", slot: "body", asset: "ghost" }],
        },
        code: "unknown_region",
        message: /placement body_image names asset ghost/,
      },
      {
        args: { operation: "apply", paths: [RECORD], base_revision: 0, changes: [] },
        code: "invalid_argument",
        message: /unknown argument paths for apply/,
      },
      {
        args: {
          operation: "apply",
          path: "../escape.json",
          base_revision: 0,
          changes: [{ kind: "crop", asset: "leg.R", rect: null }],
        },
        code: "path_escape",
        message: /may not contain a \.\. segment/,
      },
    ];
    for (const entry of cases) {
      const reply = bodyOf(await tools.call("animator_atlas", entry.args));
      assert.equal(reply.ok, false, JSON.stringify(reply));
      assert.equal(reply.error.code, entry.code, JSON.stringify(reply));
      assert.match(reply.error.message, entry.message);
    }
  });

  test("a binding the store refuses leaves the record untouched", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const before = await readFile(join(root, RECORD));

    // The placement names a slot the document does not declare, so the store
    // refuses the batch after the record model was already built and written.
    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "ghost_slot", asset: "leg.R" }],
      }),
    );
    assert.equal(reply.ok, false, JSON.stringify(reply));
    assert.equal(reply.error.code, "unknown_id");
    // The batch is proven against the live revision before the record changes,
    // so the refusal arrives with nothing written on either side.
    assert.equal(reply.error.rollback, undefined);
    assert.equal(reply.error.document.applied, undefined);
    assert.deepEqual(await readFile(join(root, RECORD)), before);
    const attachment = await attachmentOf(tools, "body_image");
    assert.deepEqual(attachment.attachment.kind.region, [0, 0, 16, 16]);
  });

  test("a version 1 packed record imports and round-trips unchanged", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const legacy = JSON.parse(await readFile(join(root, "atlas/legacy.json"), "utf8"));

    const first = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "import", from: "atlas/legacy.json" }],
        placements: [{ attachment: "legacy_image", slot: "extra", asset: "legacy.leg" }],
      }),
    );
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.record.count_after, 2);
    // A version 1 region names no source, so the cell extents are the source
    // and the placement samples that whole cell.
    assert.deepEqual(first.placements[0].region, [16, 0, 8, 8]);
    assert.deepEqual(first.placements[0].size, { x: 8, y: 8 });
    assert.equal(first.placements[0].trimmed, false);

    const written = JSON.parse(await readFile(join(root, RECORD), "utf8"));
    assert.equal(written.version, 1);
    assert.deepEqual(written.regions, legacy.regions);
    // The legacy record leaves `padding` out, so the default is not written back
    // and the record round-trips member for member.
    assert.equal(Object.hasOwn(written, "padding"), false);

    // A second import of the same legacy bytes is a no-op record change and a
    // clean round trip: the file still parses as the same version 1 record.
    const second = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: first.document.revision,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "import", from: "atlas/legacy.json" }],
        placements: [{ attachment: "legacy_image", slot: "extra", asset: "legacy.leg" }],
      }),
    );
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.deepEqual(second.record.changed, []);
    const again = JSON.parse(await readFile(join(root, RECORD), "utf8"));
    assert.deepEqual(again, legacy);
    const listed = bodyOf(
      await tools.call("animator_atlas", { operation: "pages", path: RECORD }),
    );
    assert.equal(listed.ok, true, JSON.stringify(listed));
    assert.equal(listed.pages[0].version, 1);
    assert.equal(listed.pages[0].regions, 2);
  });

  test("regions no placement names persist in the record and stay out of the document", async () => {
    const tools = await atlasTools();
    await openProject(tools);

    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "import", from: PACKED }],
        placements: [{ attachment: "imported", slot: "extra", asset: "new.leg" }],
      }),
    );
    assert.equal(reply.ok, true, JSON.stringify(reply));
    const record = await readRecord();
    // Both packed regions stay in the record; only the named one is placed.
    assert.deepEqual(
      record.regions.map((region) => region.asset),
      ["arm.L", "new.leg"],
    );
    assert.equal(await attachmentOf(tools, "imported") === undefined, false);
    assert.equal(await attachmentOf(tools, "arm_L") === undefined, true);
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    const ids = snapshot.document.skins.flatMap((skin) =>
      skin.slots.flatMap((slot) => slot.attachments.map((attachment) => attachment.id)),
    );
    assert.deepEqual(ids.sort(), ["body_image", "imported"]);
  });

  test("a locked clip time range does not cover image-side state", async () => {
    const document = JSON.parse(await readFile(join(root, "animator.json"), "utf8"));
    document.locked_time_ranges = [{ clip: "hold", start_s: 0, end_s: 1 }];
    await writeFile(join(root, "animator.json"), JSON.stringify(document, null, 2));
    const tools = await atlasTools();
    const revision = await openProject(tools);
    assert.equal(revision, 0);

    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    // No lock kind covers image-side state, which the reply states rather than
    // pretending a protected range stops an attachment edit.
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.guard.lock_kinds, "none");
    assert.deepEqual(reply.guard.locked_attachments, []);
    assert.match(reply.guard.note, /no attachment this edit names is locked/);
    assert.equal(reply.document.revision, 1);
  });

  test("an external write between the read and the commit is refused", async () => {
    const store = await createStandalone();
    const external = `${JSON.stringify({ ...heroRecord(), image: "hero-external.png" }, null, 2)}\n`;
    // Rewrite the record while the document dry run is in flight: that is the
    // window between the read the edit planned against and its own write.
    let rewrote = false;
    const racing = {
      async call(name, args) {
        const result = await store.call(name, args);
        if (!rewrote && name === "animator_apply" && args?.preview === true) {
          rewrote = true;
          await writeFile(join(root, RECORD), external);
        }
        return result;
      },
      close: store.close,
    };
    const tools = composeAtlas(composeProject(racing, { mode: "standalone", env }), {
      mode: "standalone",
      env,
    });
    await openProject(tools);

    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    assert.equal(reply.ok, false, JSON.stringify(reply));
    assert.equal(reply.error.code, "atlas_changed");
    assert.equal(reply.error.path, RECORD);
    assert.equal(reply.error.document.applied, false);
    assert.match(reply.error.expected_sha256, /^[0-9a-f]{64}$/);
    assert.match(reply.error.actual_sha256, /^[0-9a-f]{64}$/);
    assert.notEqual(reply.error.expected_sha256, reply.error.actual_sha256);
    // The other editor's bytes are kept and the document never moved.
    assert.equal(await readFile(join(root, RECORD), "utf8"), external);
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(snapshot.revision, 0);
    const attachment = await attachmentOf(tools, "body_image");
    assert.deepEqual(attachment.attachment.kind.region, [0, 0, 16, 16]);
  });

  test("an external write refuses undo instead of reverting it", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const applied = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    assert.equal(applied.ok, true, JSON.stringify(applied));
    const external = `${JSON.stringify({ ...heroRecord(), image: "hero-external.png" }, null, 2)}\n`;
    await writeFile(join(root, RECORD), external);

    const undone = bodyOf(
      await tools.call("animator_undo", { base_revision: applied.document.revision }),
    );
    assert.equal(undone.ok, false, JSON.stringify(undone));
    assert.equal(undone.error.code, "atlas_changed");
    assert.equal(undone.error.path, RECORD);
    assert.equal(undone.error.operation, "undo");
    // The refused step moved neither side: the external record is intact and
    // the placements still describe the record this session last wrote.
    assert.equal(await readFile(join(root, RECORD), "utf8"), external);
    const attachment = await attachmentOf(tools, "body_image");
    assert.deepEqual(attachment.attachment.kind.region, [18, 2, 6, 6]);
  });

  test("a refused commit restores the previous record bytes", async () => {
    const store = await createStandalone();
    let applies = 0;
    // Refuse the commit, not the dry run, so the record is already on disk when
    // the store says no: that is the one path that needs a measured rollback.
    const refusing = {
      async call(name, args) {
        if (name === "animator_apply" && args?.preview !== true) {
          applies += 1;
          if (applies > 0) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    ok: false,
                    revision: 0,
                    error: { code: "revision_conflict", message: "the store refused the commit" },
                  }),
                },
              ],
              isError: true,
            };
          }
        }
        return store.call(name, args);
      },
      close: store.close,
    };
    const tools = composeAtlas(composeProject(refusing, { mode: "standalone", env }), {
      mode: "standalone",
      env,
    });
    await openProject(tools);
    const original = await readFile(join(root, RECORD));

    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    assert.equal(reply.ok, false, JSON.stringify(reply));
    assert.equal(reply.error.code, "revision_conflict");
    assert.equal(reply.error.rollback, "the previous record bytes were restored");
    assert.deepEqual(await readFile(join(root, RECORD)), original);
    const attachment = await attachmentOf(tools, "body_image");
    assert.deepEqual(attachment.attachment.kind.region, [0, 0, 16, 16]);

    // The rolled-back edit leaves no misleading journal behind: the record is
    // the one the session read, so a later undo still reconciles cleanly.
    const undone = bodyOf(await tools.call("animator_undo", { base_revision: 0 }));
    assert.equal(undone.ok, false, JSON.stringify(undone));
    assert.deepEqual(await readFile(join(root, RECORD)), original);
  });

  test("a refused record write commits no revision", async (t) => {
    if (typeof process.getuid === "function" && process.getuid() === 0) {
      t.skip("a running root user can write into a read-only directory");
      return;
    }
    const tools = await atlasTools();
    await openProject(tools);
    const original = await readFile(join(root, RECORD));
    await chmod(join(root, "atlas"), 0o500);
    let reply;
    try {
      reply = bodyOf(
        await tools.call("animator_atlas", {
          operation: "apply",
          path: RECORD,
          base_revision: 0,
          sheet: "hero",
          skin: "default",
          sheet_path: SHEET,
          changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
          placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
        }),
      );
    } finally {
      await chmod(join(root, "atlas"), 0o700);
    }
    assert.equal(reply.ok, false, JSON.stringify(reply));
    assert.equal(reply.error.code, "write_failed");
    assert.deepEqual(await readFile(join(root, RECORD)), original);
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(snapshot.revision, 0);
    const attachment = await attachmentOf(tools, "body_image");
    assert.deepEqual(attachment.attachment.kind.region, [0, 0, 16, 16]);
  });

  test("a record-only edit is reported as outside document history", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
      }),
    );
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.record.written, true);
    assert.equal(reply.record.undo, false);
    assert.equal(reply.document.applied, false);
    assert.equal(reply.document.reason, "no rename was requested and no placement binds an attachment");
    // No revision was committed, so the record edit is not an undo step and the
    // tool says so instead of promising a restore it cannot make.
    const undone = bodyOf(await tools.call("animator_undo", { base_revision: 0 }));
    assert.equal(undone.ok, false, JSON.stringify(undone));
    assert.equal(undone.error.code, "invalid_argument");
  });

  test("a record-only edit refuses a stale revision before it writes", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const before = await readFile(join(root, RECORD));
    const crop = {
      kind: "crop",
      asset: "leg.R",
      rect: { x: 2, y: 2, width: 6, height: 6 },
    };

    // The refusal covers the preview and the commit, so a caller learns the
    // revision is stale before it ever asks for the write.
    for (const preview of [true, false]) {
      const stale = bodyOf(
        await tools.call("animator_atlas", {
          operation: "apply",
          path: RECORD,
          base_revision: 7,
          preview,
          changes: [crop],
        }),
      );
      assert.equal(stale.ok, false, JSON.stringify(stale));
      assert.equal(stale.error.code, "stale_revision");
      assert.match(stale.error.message, /base_revision 7 does not match current revision 0/);
      assert.equal(stale.error.document.base_revision, 7);
      assert.equal(stale.error.document.expected, 7);
      assert.equal(stale.error.document.actual, 0);
      assert.deepEqual(await readFile(join(root, RECORD)), before);
    }

    const applied = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        changes: [crop],
      }),
    );
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.applied, true);
    assert.equal(applied.record.written, true);
    assert.equal(applied.record.undo, false);
    assert.equal(applied.document.applied, false);
    const after = await readFile(join(root, RECORD));
    assert.notDeepEqual(after, before);
    assert.deepEqual(
      JSON.parse(after.toString("utf8")).regions.find((region) => region.asset === "leg.R").trim,
      { x: 2, y: 2, width: 6, height: 6 },
    );
    // The valid commit moves no revision, so the document still sits at the
    // base the caller proved and no history step pairs the new bytes.
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(snapshot.revision, 0);
    const undone = bodyOf(await tools.call("animator_undo", { base_revision: 0 }));
    assert.equal(undone.ok, false, JSON.stringify(undone));
  });

  test("a record-only edit refuses an explicit revision with no open document", async () => {
    const tools = await atlasTools();
    const crop = {
      kind: "crop",
      asset: "leg.R",
      rect: { x: 2, y: 2, width: 6, height: 6 },
    };
    const before = await readFile(join(root, RECORD));

    // A supplied revision is a write precondition even when no document stands
    // to compare it with, so the refusal lands before any byte is written.
    const refused = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 3,
        changes: [crop],
      }),
    );
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.error.code, "document_unavailable");
    assert.equal(refused.error.document.base_revision, 3);
    assert.deepEqual(await readFile(join(root, RECORD)), before);

    // The file-only workflow names no revision, so it keeps writing the record
    // on the strength of the digest it read.
    const reply = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        changes: [crop],
      }),
    );
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.record.written, true);
    assert.equal(reply.document.applied, false);
    const after = await readFile(join(root, RECORD));
    assert.notDeepEqual(after, before);
    assert.deepEqual(
      JSON.parse(after.toString("utf8")).regions.find((region) => region.asset === "leg.R").trim,
      { x: 2, y: 2, width: 6, height: 6 },
    );
  });

  test("undo and redo follow the journal state by state", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const original = await readFile(join(root, RECORD));
    const crop = (base, rect) =>
      tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: base,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      });
    const first = bodyOf(await crop(0, { x: 2, y: 2, width: 6, height: 6 }));
    assert.equal(first.ok, true, JSON.stringify(first));
    const firstBytes = await readFile(join(root, RECORD));
    // An unrelated edit between two atlas edits stays on the journal timeline,
    // even though it changes no placement and no record byte.
    const unrelated = bodyOf(
      await tools.call("animator_apply", {
        base_revision: first.document.revision,
        command: { type: "set_locked_bones", nodes: ["root"] },
      }),
    );
    assert.equal(unrelated.ok, true, JSON.stringify(unrelated));
    // The second crop returns the placements to the digest the first edit
    // replaced, so only the journal's order can tell the two states apart.
    const second = bodyOf(
      await crop(unrelated.revision, { x: 0, y: 0, width: 16, height: 16 }),
    );
    assert.equal(second.ok, true, JSON.stringify(second));
    const secondBytes = await readFile(join(root, RECORD));
    assert.notDeepEqual(secondBytes, firstBytes);

    const undoOne = bodyOf(
      await tools.call("animator_undo", { base_revision: second.document.revision }),
    );
    assert.equal(undoOne.ok, true, JSON.stringify(undoOne));
    assert.deepEqual(await readFile(join(root, RECORD)), firstBytes);
    assert.deepEqual(
      (await attachmentOf(tools, "body_image")).attachment.kind.region,
      [18, 2, 6, 6],
    );
    const undoTwo = bodyOf(
      await tools.call("animator_undo", { base_revision: undoOne.revision }),
    );
    assert.equal(undoTwo.ok, true, JSON.stringify(undoTwo));
    assert.deepEqual(await readFile(join(root, RECORD)), firstBytes);
    const undoThree = bodyOf(
      await tools.call("animator_undo", { base_revision: undoTwo.revision }),
    );
    assert.equal(undoThree.ok, true, JSON.stringify(undoThree));
    assert.deepEqual(await readFile(join(root, RECORD)), original);
    assert.deepEqual(
      (await attachmentOf(tools, "body_image")).attachment.kind.region,
      [0, 0, 16, 16],
    );
    // A state older than the journal cannot be paired with any record bytes, so
    // the step is refused before the document or the record moves.
    const undoFour = bodyOf(
      await tools.call("animator_undo", { base_revision: undoThree.revision }),
    );
    assert.equal(undoFour.ok, false, JSON.stringify(undoFour));
    assert.equal(undoFour.error.code, "atlas_unreconciled");
    assert.deepEqual(await readFile(join(root, RECORD)), original);
    const unchanged = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(unchanged.revision, undoThree.revision);

    const redoOne = bodyOf(
      await tools.call("animator_redo", { base_revision: undoFour.revision ?? undoThree.revision }),
    );
    assert.equal(redoOne.ok, true, JSON.stringify(redoOne));
    assert.deepEqual(await readFile(join(root, RECORD)), firstBytes);
    const redoTwo = bodyOf(
      await tools.call("animator_redo", { base_revision: redoOne.revision }),
    );
    assert.equal(redoTwo.ok, true, JSON.stringify(redoTwo));
    assert.deepEqual(await readFile(join(root, RECORD)), firstBytes);
    const redoThree = bodyOf(
      await tools.call("animator_redo", { base_revision: redoTwo.revision }),
    );
    assert.equal(redoThree.ok, true, JSON.stringify(redoThree));
    assert.deepEqual(await readFile(join(root, RECORD)), secondBytes);
    const redoFour = bodyOf(
      await tools.call("animator_redo", { base_revision: redoThree.revision }),
    );
    assert.equal(redoFour.ok, false, JSON.stringify(redoFour));
    assert.equal(redoFour.error.code, "atlas_unreconciled");
    assert.deepEqual(await readFile(join(root, RECORD)), secondBytes);
  });

  test("a record-only edit keeps its bytes on the timeline", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const original = await readFile(join(root, RECORD));
    const applied = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    assert.equal(applied.ok, true, JSON.stringify(applied));
    const appliedBytes = await readFile(join(root, RECORD));
    const recordOnly = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: applied.document.revision,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 4, y: 4, width: 4, height: 4 } }],
      }),
    );
    assert.equal(recordOnly.ok, true, JSON.stringify(recordOnly));
    assert.equal(recordOnly.record.undo, false);
    const recordOnlyBytes = await readFile(join(root, RECORD));
    // A later placement edit commits a revision, so one undo returns to the
    // state the record-only edit left, not to the bytes before it.
    const later = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: applied.document.revision,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "arm.L", rect: { x: 0, y: 0, width: 8, height: 8 } }],
        placements: [{ attachment: "arm_image", slot: "extra", asset: "arm.L" }],
      }),
    );
    assert.equal(later.ok, true, JSON.stringify(later));
    const undone = bodyOf(
      await tools.call("animator_undo", { base_revision: later.document.revision }),
    );
    assert.equal(undone.ok, true, JSON.stringify(undone));
    assert.deepEqual(await readFile(join(root, RECORD)), recordOnlyBytes);
    const undoneAgain = bodyOf(
      await tools.call("animator_undo", { base_revision: undone.revision }),
    );
    assert.equal(undoneAgain.ok, true, JSON.stringify(undoneAgain));
    assert.deepEqual(await readFile(join(root, RECORD)), original);
    const redone = bodyOf(
      await tools.call("animator_redo", { base_revision: undoneAgain.revision }),
    );
    assert.equal(redone.ok, true, JSON.stringify(redone));
    assert.deepEqual(await readFile(join(root, RECORD)), recordOnlyBytes);
    assert.notDeepEqual(appliedBytes, recordOnlyBytes);
  });

  test("a checkpoint restore moves the record with its placements", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const applied = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    assert.equal(applied.ok, true, JSON.stringify(applied));
    const firstBytes = await readFile(join(root, RECORD));
    const saved = bodyOf(
      await tools.call("animator_checkpoint", { operation: "save", name: "mid" }),
    );
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const later = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: applied.document.revision,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "arm.L", rect: { x: 0, y: 0, width: 8, height: 8 } }],
        placements: [{ attachment: "arm_image", slot: "extra", asset: "arm.L" }],
      }),
    );
    assert.equal(later.ok, true, JSON.stringify(later));
    const laterBytes = await readFile(join(root, RECORD));
    const restored = bodyOf(
      await tools.call("animator_checkpoint", {
        operation: "restore",
        name: "mid",
        base_revision: later.document.revision,
      }),
    );
    assert.equal(restored.ok, true, JSON.stringify(restored));
    assert.deepEqual(await readFile(join(root, RECORD)), firstBytes);
    assert.deepEqual(restored.atlas_record, [
      { path: RECORD, restored: true, written: true, bytes: firstBytes.length, sha256: digestOf(firstBytes) },
    ]);
    // The checkpoint predates the arm placement, so restoring it removes that
    // attachment and keeps the leg placement the checkpoint was saved with.
    assert.equal(await attachmentOf(tools, "arm_image"), undefined);
    assert.deepEqual(
      (await attachmentOf(tools, "body_image")).attachment.kind.region,
      [18, 2, 6, 6],
    );
    const undone = bodyOf(
      await tools.call("animator_undo", { base_revision: restored.revision }),
    );
    assert.equal(undone.ok, true, JSON.stringify(undone));
    assert.deepEqual(await readFile(join(root, RECORD)), laterBytes);
    const redone = bodyOf(
      await tools.call("animator_redo", { base_revision: undone.revision }),
    );
    assert.equal(redone.ok, true, JSON.stringify(redone));
    assert.deepEqual(await readFile(join(root, RECORD)), firstBytes);
    // A record the restore never wrote is reported instead of overwritten.
    const external = `${JSON.stringify({ ...heroRecord(), image: "external.png" }, null, 2)}\n`;
    await writeFile(join(root, RECORD), external);
    const refused = bodyOf(
      await tools.call("animator_checkpoint", {
        operation: "restore",
        name: "mid",
        base_revision: redone.revision,
      }),
    );
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.error.code, "atlas_changed");
    assert.equal(refused.error.operation, "restore");
    assert.equal(await readFile(join(root, RECORD), "utf8"), external);
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(snapshot.revision, redone.revision);
  });

  test("a checkpoint saved before the journal refuses its restore", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const saved = bodyOf(
      await tools.call("animator_checkpoint", { operation: "save", name: "early" }),
    );
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const applied = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    assert.equal(applied.ok, true, JSON.stringify(applied));
    const bytes = await readFile(join(root, RECORD));
    const refused = bodyOf(
      await tools.call("animator_checkpoint", {
        operation: "restore",
        name: "early",
        base_revision: applied.document.revision,
      }),
    );
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.error.code, "atlas_unreconciled");
    // The refusal came before the document moved: the placements, the record
    // bytes and the revision all still describe the edit that was applied.
    assert.deepEqual(await readFile(join(root, RECORD)), bytes);
    assert.deepEqual(
      (await attachmentOf(tools, "body_image")).attachment.kind.region,
      [18, 2, 6, 6],
    );
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(snapshot.revision, applied.document.revision);
  });

  test("loading another document drops the record journal", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const applied = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    assert.equal(applied.ok, true, JSON.stringify(applied));
    // Reopening adopts a document whose history is empty, so the journal that
    // belonged to the previous one must not be used to restore anything.
    await writeFile(join(root, RECORD), `${JSON.stringify(heroRecord(), null, 2)}\n`);
    const reopened = bodyOf(
      await tools.call("animator_project", { operation: "open", path: "animator.json" }),
    );
    assert.equal(reopened.ok, true, JSON.stringify(reopened));
    assert.equal(reopened.revision, 0);
    const undone = bodyOf(await tools.call("animator_undo", { base_revision: 0 }));
    assert.equal(undone.ok, false, JSON.stringify(undone));
    assert.equal(undone.error.code, "invalid_argument");
  });

  test("unused regions and neighbouring files survive every edit", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const packaged = await readFile(join(root, PACKED));
    const legacy = await readFile(join(root, "atlas/legacy.json"));
    const applied = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "create", asset: "new.prop", path: "parts/new.png", x: 30, y: 20, width: 8, height: 6 }],
        placements: [{ attachment: "new_prop", slot: "extra", asset: "new.prop" }],
      }),
    );
    assert.equal(applied.ok, true, JSON.stringify(applied));
    const record = await readRecord();
    // Regions no placement names keep their members and stay in the record.
    assert.deepEqual(
      record.regions.map((region) => region.asset),
      ["arm.L", "cape", "leg.R", "new.prop", "torch"],
    );
    assert.equal(record.regions.find((region) => region.asset === "cape").x, 44);
    // The other declared records are read-only neighbours and never rewritten.
    assert.deepEqual(await readFile(join(root, PACKED)), packaged);
    assert.deepEqual(await readFile(join(root, "atlas/legacy.json")), legacy);
    await tools.call("animator_undo", { base_revision: applied.document.revision });
    assert.deepEqual(await readFile(join(root, PACKED)), packaged);
    assert.deepEqual(await readFile(join(root, "atlas/legacy.json")), legacy);
  });

  test("an edit keeps page extras and unused declarations across reopen", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const custom = {
      ...heroRecord(),
      generator: { name: "atlas-audit", version: 3 },
    };
    await writeFile(join(root, RECORD), `${JSON.stringify(custom, null, 2)}\n`);
    const applied = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    assert.equal(applied.ok, true, JSON.stringify(applied));
    const first = await readRecord();
    // A page member this reader does not model survives the edit.
    assert.deepEqual(first.generator, { name: "atlas-audit", version: 3 });
    // A declared region no attachment names keeps every member it held.
    assert.deepEqual(first.regions.find((region) => region.asset === "cape").pivot, {
      x: 2,
      y: 10,
    });
    const saved = bodyOf(
      await tools.call("animator_project", {
        operation: "save",
        base_revision: applied.document.revision,
      }),
    );
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const reopened = bodyOf(
      await tools.call("animator_project", { operation: "open", path: "animator.json" }),
    );
    assert.equal(reopened.ok, true, JSON.stringify(reopened));
    // The reopened session reads the same record file: no second store and no
    // dummy attachment for the declaration no placement names.
    const second = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "arm.L", rect: { x: 0, y: 0, width: 8, height: 8 } }],
        placements: [{ attachment: "arm_image", slot: "extra", asset: "arm.L" }],
      }),
    );
    assert.equal(second.ok, true, JSON.stringify(second));
    const edited = await readRecord();
    assert.deepEqual(edited.generator, { name: "atlas-audit", version: 3 });
    assert.equal(
      edited.regions.find((region) => region.asset === "arm.L").note,
      "a member this reader does not model",
    );
    const undone = bodyOf(
      await tools.call("animator_undo", { base_revision: second.document.revision }),
    );
    assert.equal(undone.ok, true, JSON.stringify(undone));
    const restored = await readRecord();
    assert.deepEqual(restored.generator, { name: "atlas-audit", version: 3 });
    assert.deepEqual(restored.regions.find((region) => region.asset === "cape").pivot, {
      x: 2,
      y: 10,
    });
    assert.deepEqual(
      restored.regions.find((region) => region.asset === "leg.R").trim,
      { x: 2, y: 2, width: 6, height: 6 },
    );
  });

  test("unknown members and unused declarations survive record-only edits and reopen", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const custom = {
      ...heroRecord(),
      generator: { name: "atlas-audit", version: 3 },
      assets: [{ asset: "arm.L", note: "an asset-row member this reader does not model" }],
    };
    custom.regions = custom.regions.map((region) =>
      region.asset === "cape" ? { ...region, tags: ["unused", "declaration"] } : region,
    );
    await writeFile(join(root, RECORD), `${JSON.stringify(custom, null, 2)}\n`);
    const recordOnly = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
      }),
    );
    assert.equal(recordOnly.ok, true, JSON.stringify(recordOnly));
    assert.equal(recordOnly.record.written, true);
    assert.equal(recordOnly.record.undo, false);
    assert.equal(recordOnly.document.applied, false);
    const recordOnlyBytes = await readFile(join(root, RECORD));
    const afterRecordOnly = await readRecord();
    assert.deepEqual(afterRecordOnly.generator, custom.generator);
    assert.deepEqual(afterRecordOnly.assets, custom.assets);
    assert.equal(
      afterRecordOnly.regions.find((region) => region.asset === "arm.L").note,
      "a member this reader does not model",
    );
    assert.deepEqual(
      afterRecordOnly.regions.find((region) => region.asset === "cape"),
      custom.regions.find((region) => region.asset === "cape"),
    );

    // A placement edit commits one revision; one undo returns the record-only
    // bytes the journal captured, unknown members and all.
    const bound = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "arm.L", rect: { x: 0, y: 0, width: 8, height: 8 } }],
        placements: [{ attachment: "arm_image", slot: "extra", asset: "arm.L" }],
      }),
    );
    assert.equal(bound.ok, true, JSON.stringify(bound));
    const boundBytes = await readFile(join(root, RECORD));
    const undone = bodyOf(
      await tools.call("animator_undo", { base_revision: bound.document.revision }),
    );
    assert.equal(undone.ok, true, JSON.stringify(undone));
    assert.deepEqual(await readFile(join(root, RECORD)), recordOnlyBytes);
    const redone = bodyOf(await tools.call("animator_redo", { base_revision: undone.revision }));
    assert.equal(redone.ok, true, JSON.stringify(redone));
    assert.deepEqual(await readFile(join(root, RECORD)), boundBytes);

    const saved = bodyOf(
      await tools.call("animator_project", {
        operation: "save",
        base_revision: redone.revision,
      }),
    );
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const reopened = bodyOf(
      await tools.call("animator_project", { operation: "open", path: "animator.json" }),
    );
    assert.equal(reopened.ok, true, JSON.stringify(reopened));
    const reopenedRecord = await readRecord();
    assert.deepEqual(reopenedRecord.generator, custom.generator);
    assert.deepEqual(reopenedRecord.assets, custom.assets);
    assert.equal(
      reopenedRecord.regions.find((region) => region.asset === "arm.L").note,
      "a member this reader does not model",
    );
    assert.deepEqual(
      reopenedRecord.regions.find((region) => region.asset === "cape"),
      custom.regions.find((region) => region.asset === "cape"),
    );
  });

  test("a locked sheet refuses its sheet-level remapping", async (t) => {
    const store = await createStandalone();
    const tools = composeAtlas(composeProject(store, { mode: "standalone", env }), {
      mode: "standalone",
      env,
    });
    await openProject(tools);
    // Sheet asset locks live in the document store, so this check reports its own
    // gap until the committed browser package carries that command. The probe is
    // a preview, so it proves the command without committing a revision.
    const probe = await store.call("animator_apply", {
      base_revision: 0,
      command: { type: "set_locked_assets", assets: [] },
      preview: true,
    });
    if (probe.isError === true) {
      t.skip("the committed browser package predates set_locked_assets");
      return;
    }
    const locked = bodyOf(
      await store.call("animator_apply", {
        base_revision: 0,
        command: { type: "set_locked_assets", assets: ["hero"] },
      }),
    );
    assert.equal(locked.ok, true, JSON.stringify(locked));
    const before = await readFile(join(root, RECORD));
    const refused = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: locked.revision,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "create", asset: "new.prop", x: 30, y: 20, width: 8, height: 6 }],
        placements: [{ attachment: "new_prop", slot: "extra", asset: "new.prop" }],
      }),
    );
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(refused.error.message, /is locked/);
    // The record edit and the placement batch are refused together, and the
    // refusal commits neither a revision nor a history step.
    assert.deepEqual(await readFile(join(root, RECORD)), before);
    const afterRefusal = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(afterRefusal.revision, locked.revision);
    assert.deepEqual(afterRefusal.document.locked_assets, ["hero"]);
    const unlocked = bodyOf(
      await store.call("animator_apply", {
        base_revision: locked.revision,
        command: { type: "set_locked_assets", assets: [] },
      }),
    );
    assert.equal(unlocked.ok, true, JSON.stringify(unlocked));
    const applied = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: unlocked.revision,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "create", asset: "new.prop", x: 30, y: 20, width: 8, height: 6 }],
        placements: [{ attachment: "new_prop", slot: "extra", asset: "new.prop" }],
      }),
    );
    assert.equal(applied.ok, true, JSON.stringify(applied));
  });

  test("sheet and attachment locks keep the other list intact", async () => {
    const store = await createStandalone();
    const tools = composeAtlas(composeProject(store, { mode: "standalone", env }), {
      mode: "standalone",
      env,
    });
    await openProject(tools);
    const sheetLocked = bodyOf(
      await store.call("animator_apply", {
        base_revision: 0,
        command: { type: "set_locked_assets", assets: ["hero"] },
      }),
    );
    assert.equal(sheetLocked.ok, true, JSON.stringify(sheetLocked));
    const attachmentLocked = bodyOf(
      await store.call("animator_apply", {
        base_revision: sheetLocked.revision,
        command: { type: "set_locked_attachments", attachments: ["body_image"] },
      }),
    );
    assert.equal(attachmentLocked.ok, true, JSON.stringify(attachmentLocked));
    const both = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(both.document.locked_assets, ["hero"]);
    assert.deepEqual(both.document.locked_attachments, ["body_image"]);

    // The atlas unlock touches only the attachment list.
    const unlocked = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: attachmentLocked.revision,
        unlock: ["body_image"],
        changes: [],
      }),
    );
    assert.equal(unlocked.ok, true, JSON.stringify(unlocked));
    assert.deepEqual(unlocked.locks.locked_after, []);
    const afterUnlock = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(afterUnlock.document.locked_assets, ["hero"]);
    assert.deepEqual(afterUnlock.document.locked_attachments ?? [], []);

    // Re-locking the attachment leaves the sheet lock where it was.
    const relocked = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: unlocked.document.revision,
        lock: ["body_image"],
        changes: [],
      }),
    );
    assert.equal(relocked.ok, true, JSON.stringify(relocked));
    assert.deepEqual(relocked.locks.locked_after, ["body_image"]);
    const afterRelock = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(afterRelock.document.locked_assets, ["hero"]);
    assert.deepEqual(afterRelock.document.locked_attachments, ["body_image"]);

    // The sheet unlock touches only the asset list.
    const sheetUnlocked = bodyOf(
      await store.call("animator_apply", {
        base_revision: relocked.document.revision,
        command: { type: "set_locked_assets", assets: [] },
      }),
    );
    assert.equal(sheetUnlocked.ok, true, JSON.stringify(sheetUnlocked));
    const afterSheetUnlock = bodyOf(
      await tools.call("animator_inspect", { mode: "snapshot" }),
    );
    assert.deepEqual(afterSheetUnlock.document.locked_assets ?? [], []);
    assert.deepEqual(afterSheetUnlock.document.locked_attachments, ["body_image"]);
  });

  test("lock and unlock bind the attachment lock in the same batch", async (t) => {
    const store = await createStandalone();
    const tools = composeAtlas(composeProject(store, { mode: "standalone", env }), {
      mode: "standalone",
      env,
    });
    await openProject(tools);
    // Attachment locks live in the document store, so this check reports its own
    // gap until the committed browser package carries that command. The probe is
    // a preview, so it proves the command without committing a revision.
    const probe = await store.call("animator_apply", {
      base_revision: 0,
      command: { type: "set_locked_attachments", attachments: [] },
      preview: true,
    });
    if (probe.isError === true) {
      t.skip("the committed browser package predates set_locked_attachments");
      return;
    }

    const locked = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
        lock: ["body_image"],
      }),
    );
    assert.equal(locked.ok, true, JSON.stringify(locked));
    assert.deepEqual(locked.locks.locked_after, ["body_image"]);
    assert.equal(locked.guard.lock_kinds, "attachment");
    assert.deepEqual(locked.guard.locked_attachments, []);
    assert.deepEqual(locked.commands, [
      "import_atlas_metadata",
      "set_locked_attachments",
    ]);
    const guarded = await readFile(join(root, RECORD));

    const refused = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: locked.document.revision,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 4, y: 4, width: 4, height: 4 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(refused.error.message, /is locked/);
    assert.deepEqual(await readFile(join(root, RECORD)), guarded);
    const attachment = await attachmentOf(tools, "body_image");
    assert.deepEqual(attachment.attachment.kind.region, [18, 2, 6, 6]);

    // An unlocked attachment of the same sheet stays editable.
    const other = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: locked.document.revision,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "arm.L", rect: { x: 0, y: 0, width: 8, height: 8 } }],
        placements: [{ attachment: "arm_image", slot: "extra", asset: "arm.L" }],
      }),
    );
    assert.equal(other.ok, true, JSON.stringify(other));
    // The lock list is document state, so a save and reopen keeps it, and the
    // unlocked sibling edit survives the same round trip.
    const saved = bodyOf(
      await tools.call("animator_project", {
        operation: "save",
        base_revision: other.document.revision,
      }),
    );
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const reopened = bodyOf(
      await tools.call("animator_project", { operation: "open", path: "animator.json" }),
    );
    assert.equal(reopened.ok, true, JSON.stringify(reopened));
    const persisted = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(persisted.document.locked_attachments, ["body_image"]);


    const unlocked = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: reopened.revision,
        unlock: ["body_image"],
        changes: [],
      }),
    );
    assert.equal(unlocked.ok, true, JSON.stringify(unlocked));
    assert.deepEqual(unlocked.locks.locked_after, []);
    assert.equal(unlocked.document.applied, true);
  });

  test("one undo restores the lock and the record of a lock edit", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const original = await readFile(join(root, RECORD));
    const locked = bodyOf(
      await tools.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
        lock: ["body_image"],
      }),
    );
    assert.equal(locked.ok, true, JSON.stringify(locked));
    const lockedBytes = await readFile(join(root, RECORD));
    const undone = bodyOf(
      await tools.call("animator_undo", { base_revision: locked.document.revision }),
    );
    assert.equal(undone.ok, true, JSON.stringify(undone));
    const unlockedSnapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(unlockedSnapshot.document.locked_attachments ?? [], []);
    assert.deepEqual(await readFile(join(root, RECORD)), original);
    assert.deepEqual(
      (await attachmentOf(tools, "body_image")).attachment.kind.region,
      [0, 0, 16, 16],
    );
    const redone = bodyOf(
      await tools.call("animator_redo", { base_revision: undone.revision }),
    );
    assert.equal(redone.ok, true, JSON.stringify(redone));
    const relockedSnapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(relockedSnapshot.document.locked_attachments, ["body_image"]);
    assert.deepEqual(await readFile(join(root, RECORD)), lockedBytes);
    assert.deepEqual(
      (await attachmentOf(tools, "body_image")).attachment.kind.region,
      [18, 2, 6, 6],
    );
  });

  test("strict scoped editing refuses the batch and keeps the record", async () => {
    const tools = await atlasTools();
    await openProject(tools);
    const before = await readFile(join(root, RECORD));
    const strictEnv = { ...env, AVENGINE_ANIMATOR_MCP_SCOPED_EDITING: "1" };
    const strict = composeAtlas(
      composeProject(composeScope(await createStandalone(), { env: strictEnv }), { env: strictEnv }),
      { env: strictEnv },
    );
    const opened = bodyOf(
      await strict.call("animator_project", { operation: "open", path: "animator.json" }),
    );
    assert.equal(opened.ok, true, JSON.stringify(opened));

    const reply = bodyOf(
      await strict.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      }),
    );
    assert.equal(reply.ok, false, JSON.stringify(reply));
    assert.equal(reply.error.code, "unscoped_write");
    assert.deepEqual(await readFile(join(root, RECORD)), before);
  });
});

describe("animator_atlas apply over stdio", () => {
  let stdioRoot;

  before(async () => {
    stdioRoot = await mkdtemp(join(tmpdir(), "animator-atlas-stdio-"));
    await writeFixtures(stdioRoot);
  });

  after(async () => {
    await rm(stdioRoot, { recursive: true, force: true });
  });

  /**
   * One live stdio server, so a test can write a file between two calls.
   *
   * The synchronous transport checks feed every call before the process starts;
   * a stale external edit needs a write between an authored commit and the step
   * that would revert it, which only a live child process allows.
   */
  function stdioClient() {
    const childEnv = { ...process.env, AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: stdioRoot };
    delete childEnv.AVENGINE_ANIMATOR_MCP_BRIDGE;
    delete childEnv.AVENGINE_ANIMATOR_MCP_SCOPED_EDITING;
    const child = spawn(process.execPath, [server], {
      stdio: ["pipe", "pipe", "pipe"],
      env: childEnv,
    });
    const waiting = new Map();
    let buffer = "";
    let nextId = 0;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line === "") continue;
        const message = JSON.parse(line);
        const settle = waiting.get(message.id);
        if (settle !== undefined) {
          waiting.delete(message.id);
          settle(message);
        }
      }
    });
    const send = (payload) =>
      new Promise((resolve, reject) => {
        const id = (nextId += 1);
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`stdio timeout after ${payload.method}`));
        }, 120_000);
        waiting.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...payload })}\n`);
      });
    return {
      initialize() {
        return send({
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "atlas-order", version: "1" },
          },
        });
      },
      async call(name, args) {
        const message = await send({
          method: "tools/call",
          params: { name, arguments: args },
        });
        return JSON.parse(message.result.content[0].text);
      },
      close() {
        return new Promise((resolve) => {
          child.once("exit", resolve);
          child.stdin.end();
          child.kill();
        });
      },
    };
  }

  test("preview, apply, undo, redo and reopen agree over the real transport", async () => {
    const original = await readFile(join(stdioRoot, RECORD));
    const crop = {
      kind: "crop",
      asset: "leg.R",
      rect: { x: 2, y: 2, width: 6, height: 6 },
    };
    const armCrop = {
      kind: "crop",
      asset: "arm.L",
      rect: { x: 0, y: 0, width: 8, height: 8 },
    };
    const legCrop = {
      kind: "crop",
      asset: "leg.R",
      rect: { x: 0, y: 0, width: 8, height: 8 },
    };
    const placement = { attachment: "body_image", slot: "body", asset: "leg.R" };
    const calls = [
      [1, "animator_project", { operation: "open", path: "animator.json" }],
      [
        2,
        "animator_atlas",
        {
          operation: "apply",
          path: RECORD,
          base_revision: 0,
          preview: true,
          sheet: "hero",
          skin: "default",
          sheet_path: SHEET,
          changes: [crop],
          placements: [placement],
        },
      ],
      // A stale revision is refused before either side is touched.
      [
        3,
        "animator_atlas",
        {
          operation: "apply",
          path: RECORD,
          base_revision: 9,
          sheet: "hero",
          skin: "default",
          sheet_path: SHEET,
          changes: [crop],
          placements: [placement],
        },
      ],
      [
        4,
        "animator_atlas",
        {
          operation: "apply",
          path: RECORD,
          base_revision: 0,
          sheet: "hero",
          skin: "default",
          sheet_path: SHEET,
          changes: [crop],
          placements: [placement],
        },
      ],
      [5, "animator_undo", { base_revision: 1 }],
      [6, "animator_redo", { base_revision: 2 }],
      [7, "animator_project", { operation: "save", base_revision: 3 }],
      [8, "animator_project", { operation: "open", path: "animator.json" }],
      // The reopened document is a new namespace: one atlas edit, one saved
      // checkpoint, a second edit and a restore of the checkpoint.
      [
        9,
        "animator_atlas",
        {
          operation: "apply",
          path: RECORD,
          base_revision: 0,
          sheet: "hero",
          skin: "default",
          sheet_path: SHEET,
          changes: [armCrop],
          placements: [{ attachment: "arm_image", slot: "extra", asset: "arm.L" }],
        },
      ],
      [10, "animator_checkpoint", { operation: "save", name: "after" }],
      [
        11,
        "animator_atlas",
        {
          operation: "apply",
          path: RECORD,
          base_revision: 1,
          sheet: "hero",
          skin: "default",
          sheet_path: SHEET,
          changes: [legCrop],
          placements: [placement],
        },
      ],
      [12, "animator_checkpoint", { operation: "restore", name: "after", base_revision: 2 }],
    ];
    const lines = [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "atlas-apply", version: "1" },
        },
      }),
      ...calls.map(([id, name, args]) =>
        JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
      ),
    ].join("\n");
    const env = { ...process.env, AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: stdioRoot };
    delete env.AVENGINE_ANIMATOR_MCP_BRIDGE;
    delete env.AVENGINE_ANIMATOR_MCP_SCOPED_EDITING;
    const result = spawnSync(process.execPath, [server], {
      input: `${lines}\n`,
      encoding: "utf8",
      env,
      timeout: 180_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    assert.equal(result.status, 0, result.stderr);
    const bodies = new Map();
    for (const line of result.stdout.trim().split("\n")) {
      const message = JSON.parse(line);
      if (message.id === 0) continue;
      bodies.set(message.id, JSON.parse(message.result.content[0].text));
    }
    assert.equal(bodies.get(1).ok, true, JSON.stringify(bodies.get(1)));
    const preview = bodies.get(2);
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.equal(preview.record.written, false);
    const stale = bodies.get(3);
    assert.equal(stale.ok, false, JSON.stringify(stale));
    assert.equal(stale.error.code, "stale_revision");
    const applied = bodies.get(4);
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.record.written, true);
    assert.equal(applied.document.revision, 1);

    const written = JSON.parse(await readFile(join(stdioRoot, RECORD), "utf8"));
    const writtenLeg = written.regions.find((region) => region.asset === "leg.R");
    assert.deepEqual(writtenLeg.trim, { x: 2, y: 2, width: 6, height: 6 });

    // The undo and redo cross the transport with the record kept in step. The
    // batch runs to completion, so the replies carry the bytes each step wrote.
    const undone = bodies.get(5);
    assert.equal(undone.ok, true, JSON.stringify(undone));
    assert.equal(undone.revision, 2);
    assert.equal(undone.atlas_record[0].restored, true);
    assert.equal(undone.atlas_record[0].written, true);
    assert.equal(undone.atlas_record[0].sha256, digestOf(original));
    const redone = bodies.get(6);
    assert.equal(redone.ok, true, JSON.stringify(redone));
    assert.equal(redone.revision, 3);
    assert.equal(redone.atlas_record[0].restored, true);
    assert.equal(redone.atlas_record[0].sha256, applied.record.sha256);
    const afterRedo = JSON.parse(await readFile(join(stdioRoot, RECORD), "utf8"));
    assert.deepEqual(afterRedo.regions.find((region) => region.asset === "leg.R").trim, {
      x: 2,
      y: 2,
      width: 6,
      height: 6,
    });

    // Saving and reopening reads the document the record was authored with.
    const saved = bodies.get(7);
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const opened = bodies.get(8);
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.revision, 0);
    const reopened = await readFile(join(stdioRoot, "animator.json"), "utf8");
    const document = JSON.parse(reopened);
    const attachment = document.skins
      .flatMap((skin) => skin.slots)
      .flatMap((slot) => slot.attachments)
      .find((entry) => entry.id === "body_image");
    assert.deepEqual(attachment.kind.region, [18, 2, 6, 6]);
    assert.deepEqual(
      JSON.parse(await readFile(join(stdioRoot, RECORD), "utf8")).regions.find(
        (region) => region.asset === "leg.R",
      ).trim,
      { x: 2, y: 2, width: 6, height: 6 },
    );
    // The checkpoint restore crosses the transport with the record bytes of the
    // state it saved, so the later leg edit is reverted and the untouched cape
    // and torch declarations survive the round trip.
    const armApplied = bodies.get(9);
    assert.equal(armApplied.ok, true, JSON.stringify(armApplied));
    assert.equal(bodies.get(10).ok, true, JSON.stringify(bodies.get(10)));
    const legApplied = bodies.get(11);
    assert.equal(legApplied.ok, true, JSON.stringify(legApplied));
    const checkpointRestored = bodies.get(12);
    assert.equal(checkpointRestored.ok, true, JSON.stringify(checkpointRestored));
    assert.equal(checkpointRestored.revision, 3);
    const restoredBytes = await readFile(join(stdioRoot, RECORD));
    assert.deepEqual(checkpointRestored.atlas_record, [
      { path: RECORD, restored: true, written: true, bytes: restoredBytes.length, sha256: digestOf(restoredBytes) },
    ]);
    const restoredRecord = JSON.parse(restoredBytes.toString("utf8"));
    assert.deepEqual(
      restoredRecord.regions.find((region) => region.asset === "leg.R").trim,
      { x: 2, y: 2, width: 6, height: 6 },
    );
    assert.deepEqual(
      restoredRecord.regions.find((region) => region.asset === "cape").pivot,
      { x: 2, y: 10 },
    );
    assert.equal(
      restoredRecord.regions.find((region) => region.asset === "torch").rotated,
      90,
    );
    assert.equal(
      restoredRecord.regions.find((region) => region.asset === "arm.L").note,
      "a member this reader does not model",
    );
    const restoredDocument = JSON.parse(await readFile(join(stdioRoot, "animator.json"), "utf8"));
    assert.deepEqual(
      restoredDocument.skins
        .flatMap((skin) => skin.slots)
        .flatMap((slot) => slot.attachments)
        .find((entry) => entry.id === "body_image").kind.region,
      [18, 2, 6, 6],
    );
  });
  test("a stale external record refuses undo and restore over the live transport", async () => {
    await writeFixtures(stdioRoot);
    const client = stdioClient();
    try {
      await client.initialize();
      const opened = await client.call("animator_project", {
        operation: "open",
        path: "animator.json",
      });
      assert.equal(opened.ok, true, JSON.stringify(opened));
      const applied = await client.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        sheet: "hero",
        skin: "default",
        sheet_path: SHEET,
        changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
        placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
      });
      assert.equal(applied.ok, true, JSON.stringify(applied));
      const authored = await readFile(join(stdioRoot, RECORD));
      const parsed = JSON.parse(authored.toString("utf8"));
      // Regions no placement names keep every member they were read with.
      assert.equal(
        parsed.regions.find((region) => region.asset === "arm.L").note,
        "a member this reader does not model",
      );
      assert.deepEqual(
        parsed.regions.find((region) => region.asset === "cape").pivot,
        { x: 2, y: 10 },
      );
      const saved = await client.call("animator_checkpoint", {
        operation: "save",
        name: "mid",
      });
      assert.equal(saved.ok, true, JSON.stringify(saved));

      // Another editor writes the record while this session holds both a
      // journaled state and a paired checkpoint.
      const external = `${JSON.stringify({ ...parsed, image: "external.png" }, null, 2)}\n`;
      await writeFile(join(stdioRoot, RECORD), external);
      const undone = await client.call("animator_undo", {
        base_revision: applied.document.revision,
      });
      assert.equal(undone.ok, false, JSON.stringify(undone));
      assert.equal(undone.error.code, "atlas_changed");
      const restore = await client.call("animator_checkpoint", {
        operation: "restore",
        name: "mid",
        base_revision: applied.document.revision,
      });
      assert.equal(restore.ok, false, JSON.stringify(restore));
      assert.equal(restore.error.code, "atlas_changed");
      // Both refusals came before mutation: the external bytes and the
      // placements still describe the document this session last wrote.
      assert.equal(await readFile(join(stdioRoot, RECORD), "utf8"), external);
      const unchanged = await client.call("animator_inspect", { mode: "snapshot" });
      assert.equal(unchanged.revision, applied.document.revision);

      // Once the authored bytes are back, the same restore is paired again.
      await writeFile(join(stdioRoot, RECORD), authored);
      const restored = await client.call("animator_checkpoint", {
        operation: "restore",
        name: "mid",
        base_revision: applied.document.revision,
      });
      assert.equal(restored.ok, true, JSON.stringify(restored));
      assert.equal(restored.atlas_record[0].restored, true);
      assert.equal(restored.atlas_record[0].sha256, digestOf(authored));
    } finally {
      await client.close();
    }
  });

  test("a stale record-only revision is refused over the real transport", async () => {
    await writeFixtures(stdioRoot);
    const client = stdioClient();
    try {
      await client.initialize();
      const opened = await client.call("animator_project", {
        operation: "open",
        path: "animator.json",
      });
      assert.equal(opened.ok, true, JSON.stringify(opened));
      const before = await readFile(join(stdioRoot, RECORD));
      const changes = [
        { kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } },
      ];
      const stale = await client.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 7,
        changes,
      });
      assert.equal(stale.ok, false, JSON.stringify(stale));
      assert.equal(stale.error.code, "stale_revision");
      assert.equal(stale.error.document.base_revision, 7);
      assert.equal(stale.error.document.actual, 0);
      // The refusal landed before either side changed.
      assert.deepEqual(await readFile(join(stdioRoot, RECORD)), before);
      const snapshot = await client.call("animator_inspect", { mode: "snapshot" });
      assert.equal(snapshot.revision, 0);

      const applied = await client.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        changes,
      });
      assert.equal(applied.ok, true, JSON.stringify(applied));
      assert.equal(applied.record.written, true);
      assert.equal(applied.record.undo, false);
      assert.equal(applied.document.applied, false);
      const after = await readFile(join(stdioRoot, RECORD));
      assert.notDeepEqual(after, before);
      assert.deepEqual(
        JSON.parse(after.toString("utf8")).regions.find((region) => region.asset === "leg.R").trim,
        { x: 2, y: 2, width: 6, height: 6 },
      );
    } finally {
      await client.close();
    }
  });

  test("an explicit revision without a document is refused over the real transport", async () => {
    await writeFixtures(stdioRoot);
    const client = stdioClient();
    try {
      await client.initialize();
      const before = await readFile(join(stdioRoot, RECORD));
      const changes = [
        { kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } },
      ];
      // No project was opened, so a supplied revision cannot be checked against
      // a live document and the edit is refused with the bytes untouched.
      const refused = await client.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        base_revision: 0,
        changes,
      });
      assert.equal(refused.ok, false, JSON.stringify(refused));
      assert.equal(refused.error.code, "document_unavailable");
      assert.equal(refused.error.document.base_revision, 0);
      assert.deepEqual(await readFile(join(stdioRoot, RECORD)), before);

      // Omitting the revision is the file-only workflow, which still writes.
      const applied = await client.call("animator_atlas", {
        operation: "apply",
        path: RECORD,
        changes,
      });
      assert.equal(applied.ok, true, JSON.stringify(applied));
      assert.equal(applied.record.written, true);
      assert.equal(applied.document.applied, false);
      assert.notDeepEqual(await readFile(join(stdioRoot, RECORD)), before);
    } finally {
      await client.close();
    }
  });
});
