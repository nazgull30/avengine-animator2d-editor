//! Authoring checks for `animator_atlas` `apply` over one project root.
//!
//! The tool is composed exactly as the standalone server composes it, over a
//! real WebAssembly store and one opt-in filesystem root, so every case runs the
//! shared Rust command layer, the revision check and the record writer. One
//! extra case speaks the real stdio transport so the advertised surface is
//! exercised end to end and not only in process.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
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

    // One atomic batch is one undo step: the store returns the previous region.
    const undone = bodyOf(
      await tools.call("animator_undo", { base_revision: reply.document.revision }),
    );
    assert.equal(undone.ok, true, JSON.stringify(undone));
    const restored = await attachmentOf(tools, "body_image");
    assert.deepEqual(restored.attachment.kind.region, [0, 0, 16, 16]);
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
        args: { operation: "apply", path: RECORD, changes: [{ kind: "crop", asset: "leg.R", rect: null }] },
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
    assert.match(reply.guard.note, /no authoring lock kind covers image-side state/);
    assert.equal(reply.document.revision, 1);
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

  test("preview, apply and the record on disk agree over the real transport", async () => {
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
          changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
          placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
        },
      ],
      [
        3,
        "animator_atlas",
        {
          operation: "apply",
          path: RECORD,
          base_revision: 0,
          sheet: "hero",
          skin: "default",
          sheet_path: SHEET,
          changes: [{ kind: "crop", asset: "leg.R", rect: { x: 2, y: 2, width: 6, height: 6 } }],
          placements: [{ attachment: "body_image", slot: "body", asset: "leg.R" }],
        },
      ],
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
    const applied = bodies.get(3);
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.record.written, true);
    assert.equal(applied.document.revision, 1);

    const record = JSON.parse(await readFile(join(stdioRoot, RECORD), "utf8"));
    const leg = record.regions.find((region) => region.asset === "leg.R");
    assert.deepEqual(leg.trim, { x: 2, y: 2, width: 6, height: 6 });
  });
});
