//! Independent acceptance checks for layered character assembly.
//!
//! Three input shapes reach the same skeleton: Photoshop-style layers with
//! placement and stacking, a folder of separate PNGs, and one packed sheet whose
//! regions are rotated and trimmed. Every case drives the real standalone stdio
//! server against a real project root; no browser, launcher or bridge is
//! involved, and no bitmap is interpreted by eye or by a model.
//!
//! Bitmaps, alpha bounds, quarter turns and trim comparisons come from
//! `fixtures/assembly/assembly_png.py`, which decodes and re-encodes PNG with the
//! Python standard library only. The checks compare what the shipped tools report
//! against those independent numbers:
//!
//! * PSD-shaped bounds place artwork where the documented pivot formula says,
//!   and stacking follows `draw_order`;
//! * separate PNGs stay whole-image attachments and need no record;
//! * a rotated, trimmed region samples exactly the source pixels it claims;
//! * repacking the same artwork (trim, quarter turn, new pivot) keeps the visible
//!   pose on the stage;
//! * a crop, an attachment lock and an asset lock each stay atomic, and one undo
//!   reverses one revision;
//! * compact attachment discovery, placement and pivot edits, slot reassignment,
//!   slot order and save/reopen keep identity, geometry and stacking;
//! * a placement-only atlas apply writes no dummy change and keeps record bytes,
//!   and a preview writes neither side.
//!
//! The shared commands the first version asserted as gaps are listed in
//! `fixtures/assembly/README.md`.
//!
//! Fixtures are generated under `runs/assembly-fixtures/` (or
//! `ASSEMBLY_FIXTURE_ROOT`) and a scratch project is copied per case, so nothing
//! is committed as evidence and `examples/` is never touched.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { before, describe, test } from "node:test";

import { openMcpServer } from "./stdio-client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const PY = join(here, "fixtures/assembly/assembly_png.py");
const FIXTURES = resolve(
  process.env.ASSEMBLY_FIXTURE_ROOT ?? join(repo, "runs/assembly-fixtures"),
);

/** Run one Python fixture command and parse its JSON stdout. */
function python(...args) {
  const run = spawnSync("python3", [PY, ...args], { cwd: repo, encoding: "utf8" });
  assert.equal(run.status, 0, `${args[0]} failed: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

const close = (left, right, tolerance = 1e-9) => Math.abs(left - right) <= tolerance;

let fixtures;

before(() => {
  python("build", FIXTURES);
  fixtures = {
    layers: python("layers", FIXTURES),
    placements: {
      trimmed: python("placements", join(FIXTURES, "atlas/character.json")),
      flat: python("placements", join(FIXTURES, "atlas/character-flat.json")),
      psd: python("placements", join(FIXTURES, "psd/layers.json")),
    },
    pixels: {
      trimmed: python(
        "verify",
        join(FIXTURES, "atlas/character.json"),
        join(FIXTURES, "atlas/character.png"),
        FIXTURES,
      ),
      flat: python(
        "verify",
        join(FIXTURES, "atlas/character-flat.json"),
        join(FIXTURES, "atlas/character-flat.png"),
        FIXTURES,
      ),
      psd: python(
        "verify",
        join(FIXTURES, "psd/layers.json"),
        join(FIXTURES, "psd/layers.png"),
        FIXTURES,
      ),
    },
    parts: [
      ["head", [24, 20], [4, 3, 16, 14]],
      ["torso", [30, 28], [2, 2, 26, 24]],
      ["arm.L", [12, 26], [2, 1, 8, 24]],
      ["arm.R", [12, 26], [2, 3, 8, 20]],
      ["leg.L", [14, 30], [2, 1, 10, 28]],
      ["leg.R", [14, 30], [3, 2, 8, 26]],
    ].map(([asset, size, opaque]) => ({ asset, size, opaque })),
  };
});

/** Call a tool that is expected to refuse, returning the failure body. */
async function refusal(tools, name, args) {
  const reply = await tools.callRaw(name, args);
  assert.equal(reply.isError, true, `${name} was expected to refuse`);
  const text = (reply.content ?? []).map((part) => part.text ?? "").join("\n");
  return JSON.parse(text);
}

/** A fresh project root holding a copy of the fixtures and one document. */
async function openAssembly() {
  const root = await mkdtemp(join(tmpdir(), "animator-assembly-"));
  await cp(FIXTURES, root, { recursive: true });
  await cp(join(here, "fixtures/assembly/animator.json"), join(root, "animator.json"));
  const server = await openMcpServer({
    env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
  });
  const tools = {
    root,
    call: server.call,
    callRaw: server.callRaw,
    async snapshot() {
      const snapshot = await server.call("animator_inspect", { mode: "snapshot" });
      assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
      tools.revision = snapshot.revision ?? tools.revision;
      return snapshot.document;
    },
    async close() {
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
  const opened = await server.call("animator_project", {
    operation: "open",
    path: "animator.json",
  });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  tools.revision = opened.revision;
  return tools;
}

/** The store's current revision, read without changing the tracked one. */
async function liveRevision(tools) {
  const snapshot = await tools.call("animator_inspect", { mode: "snapshot" });
  assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
  return snapshot.revision;
}

/** Every attachment of one document, keyed by id, with its slot. */
function attachmentsOf(document) {
  const out = new Map();
  for (const skin of document.skins) {
    for (const slot of skin.slots) {
      for (const attachment of slot.attachments) {
        out.set(attachment.id, { slot: slot.slot, attachment });
      }
    }
  }
  return out;
}

/** Apply one command batch at the current revision, then advance it. */
async function apply(tools, commands) {
  const reply = await tools.call("animator_apply", {
    base_revision: tools.revision,
    command: commands.length === 1 ? commands[0] : { type: "batch", commands },
  });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  tools.revision = reply.revision ?? tools.revision + 1;
  return reply;
}

/** Undo one revision and advance the tracked revision. */
async function undo(tools) {
  const reply = await tools.call("animator_undo", { base_revision: tools.revision });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  tools.revision = reply.revision;
  return reply;
}

async function record(name) {
  return JSON.parse(await readFile(join(FIXTURES, name), "utf8"));
}

/**
 * Apply one packed record through `animator_atlas apply`.
 *
 * The record is applied exactly as read: an empty `changes` list is allowed
 * beside placements, so no region is restated as a no-op adjustment. The
 * returned record bytes are the input bytes, and `preview` proves the same
 * batch against the live revision without writing either side.
 */
async function importRecord(tools, { path, sheet, sheetPath, prefix, slots = {}, preview = false }) {
  const metadata = await record(path);
  const reply = await tools.call("animator_atlas", {
    operation: "apply",
    path,
    base_revision: tools.revision,
    ...(preview ? { preview: true } : {}),
    sheet,
    sheet_path: sheetPath,
    skin: "default",
    changes: [],
    placements: metadata.regions.map((region) => ({
      attachment: `${prefix}.${region.asset}`,
      slot: slots[region.asset] ?? region.asset,
      asset: region.asset,
    })),
  });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.applied, !preview, JSON.stringify(reply));
  if (!preview) tools.revision = reply.document.revision;
  return { reply, metadata };
}

/** Assert one attachment matches an independently computed placement. */
function assertPlacement(attachment, expected, label) {
  assert.deepEqual(attachment.kind.region, expected.region, `${label} region`);
  assert.ok(close(attachment.kind.size.x, expected.size_px[0]), `${label} size.x`);
  assert.ok(close(attachment.kind.size.y, expected.size_px[1]), `${label} size.y`);
  assert.ok(close(attachment.pivot.offset.x, expected.offset_px[0]), `${label} offset.x`);
  assert.ok(close(attachment.pivot.offset.y, expected.offset_px[1]), `${label} offset.y`);
  assert.ok(close(attachment.pivot.rotation_rad, expected.rotation_rad), `${label} rotation`);
}

/** Every attachment id a document holds, by slot name. */
function attachmentIdsOf(document) {
  const ids = new Map();
  for (const skin of document.skins) {
    for (const slot of skin.slots) {
      ids.set(
        slot.slot,
        slot.attachments.map((attachment) => attachment.id),
      );
    }
  }
  return ids;
}

/** Rotate one point by whole clockwise quarter turns. */
function turn(point, turns) {
  let current = point;
  for (let index = 0; index < ((turns % 4) + 4) % 4; index += 1) {
    current = [-current[1], current[0]];
  }
  return current;
}

/** World rectangle of the quad one attachment draws, in rig units. */
function worldRect(attachment) {
  const size = attachment.kind.size;
  const offset = attachment.pivot.offset;
  const turns = Math.round(attachment.pivot.rotation_rad / (Math.PI / 2));
  const half = [size.x / 2, size.y / 2];
  const corners = [
    [-half[0], -half[1]],
    [half[0], -half[1]],
    [-half[0], half[1]],
    [half[0], half[1]],
  ].map(([x, y]) => {
    const [px, py] = turn([x, y], turns);
    return [px + offset.x, py + offset.y];
  });
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  return [
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
  ];
}

/**
 * World rectangle of an axis-aligned sub-rectangle of the region one
 * rotation-free attachment samples. `rect` is in the same pixel space as
 * `kind.region`, and the drawn quad covers that region exactly. Pixel rows are
 * y-down while the document is y-up, so the vertical edge flips.
 */
function worldRegionRect(attachment, rect) {
  const region = attachment.kind.region;
  const size = attachment.kind.size;
  const offset = attachment.pivot.offset;
  return [
    offset.x + (rect[0] - region[0]) - size.x / 2,
    offset.y + size.y / 2 - (rect[1] - region[1] + rect[3]),
    rect[2],
    rect[3],
  ];
}

function assertRect(actual, expected, label) {
  assert.equal(actual.length, expected.length, label);
  for (let index = 0; index < actual.length; index += 1) {
    assert.ok(
      close(actual[index], expected[index]),
      `${label}[${index}]: ${actual[index]} != ${expected[index]}`,
    );
  }
}

describe("layered character assembly acceptance", () => {
  test("PSD layer bounds place artwork and stack in draw order", async () => {
    const tools = await openAssembly();
    try {
      const layers = fixtures.layers;
      assert.deepEqual(layers.dropped, ["Hidden"]);
      assert.equal(layers.layers.length, 5);

      const commands = layers.stacking.map((layer) => ({
        type: "create_image_attachment",
        slot: layer.id,
        id: `psd.${layer.id}`,
        name: layer.name,
        asset: `psd.${layer.id}`,
        region: null,
        pivot: { offset: { x: layer.pivot_offset[0], y: layer.pivot_offset[1] }, rotation_rad: 0 },
        size: { x: layer.size[0], y: layer.size[1] },
      }));
      // One batch is one revision, so the whole assembly undoes at once.
      await apply(tools, commands);

      const document = await tools.snapshot();
      const attachments = attachmentsOf(document);
      for (const layer of layers.stacking) {
        const entry = attachments.get(`psd.${layer.id}`);
        assert.ok(entry, `psd.${layer.id} exists`);
        assert.equal(entry.slot, layer.id);
        assert.equal(entry.attachment.kind.region, null, "a PSD layer is whole-image");
        assert.ok(close(entry.attachment.kind.size.x, layer.size[0]), layer.id);
        assert.ok(close(entry.attachment.kind.size.y, layer.size[1]), layer.id);
        assert.ok(close(entry.attachment.pivot.offset.x, layer.pivot_offset[0]), layer.id);
        assert.ok(close(entry.attachment.pivot.offset.y, layer.pivot_offset[1]), layer.id);
        assert.equal(entry.attachment.pivot.rotation_rad, 0);
      }
      assert.equal(attachments.size, layers.stacking.length);

      const stacked = [...document.slots]
        .sort((left, right) => left.draw_order - right.draw_order)
        .map((slot) => slot.id);
      assert.deepEqual(stacked.slice(0, layers.stacking.length), layers.visible);

      await undo(tools);
      assert.equal(attachmentsOf(await tools.snapshot()).size, 0);
    } finally {
      await tools.close();
    }
  });

  test("PSD placement and atlas placement agree on the same bounds", async () => {
    const tools = await openAssembly();
    try {
      // The packed record expresses the PSD layer bounds through the atlas
      // contract, so both paths must resolve the same pivot offsets and sizes.
      await importRecord(tools, {
        path: "psd/layers.json",
        sheet: "psd.sheet",
        sheetPath: "psd/layers.png",
        prefix: "placement",
        slots: Object.fromEntries(
          fixtures.layers.stacking.map((layer) => [`psd.${layer.id}`, layer.id]),
        ),
      });
      const document = await tools.snapshot();
      const attachments = attachmentsOf(document);
      const layers = fixtures.layers.stacking;
      for (const layer of layers) {
        const id = `psd.${layer.id}`;
        const entry = attachments.get(`placement.${id}`);
        assert.ok(entry, `placement.${id} was created`);
        assert.equal(entry.attachment.kind.asset, "psd.sheet");
        assertPlacement(entry.attachment, fixtures.placements.psd[id], id);
        assert.ok(
          close(entry.attachment.pivot.offset.x, layer.pivot_offset[0]),
          `${id} pivot.x agrees with the PSD formula`,
        );
        assert.ok(
          close(entry.attachment.pivot.offset.y, layer.pivot_offset[1]),
          `${id} pivot.y agrees with the PSD formula`,
        );
        assert.ok(close(entry.attachment.kind.size.x, layer.size[0]), `${id} size.x`);
        assert.ok(close(entry.attachment.kind.size.y, layer.size[1]), `${id} size.y`);
      }
      assert.equal(fixtures.pixels.psd.mismatched_pixels, 0);
    } finally {
      await tools.close();
    }
  });

  test("separate PNGs stay whole and need no sheet", async () => {
    const tools = await openAssembly();
    try {
      const layers = fixtures.layers.stacking;
      // One patch creates the whole separate-PNG shape: a whole-image
      // attachment needs no sheet and no atlas record.
      const created = await tools.call("animator_patch", {
        base_revision: tools.revision,
        operations: layers.map((layer) => ({
          op: "create",
          kind: "attachment",
          value: {
            slot: layer.id,
            id: `psd.${layer.id}`,
            name: layer.name,
            asset: `psd.${layer.id}`,
            region: null,
            pivot: {
              offset: { x: layer.pivot_offset[0], y: layer.pivot_offset[1] },
              rotation_rad: 0,
            },
            size: { x: layer.size[0], y: layer.size[1] },
          },
        })),
      });
      assert.equal(created.ok, true, JSON.stringify(created));
      tools.revision = created.revision;

      const listed = await tools.call("animator_assets", { action: "list" });
      assert.equal(listed.ok, true, JSON.stringify(listed));
      const declared = new Set(listed.assets.map((asset) => asset.asset));
      for (const layer of layers) assert.ok(declared.has(`psd.${layer.id}`));

      for (const [, entry] of attachmentsOf(await tools.snapshot())) {
        assert.equal(entry.attachment.kind.kind, "image");
        assert.equal(entry.attachment.kind.region, null);
      }
      // Every layer PNG is opaque over its whole bounds, so a trim pass would
      // reclaim nothing and the separate-PNG shape needs no record at all.
      for (const layer of layers) {
        const metrics = python("metrics", join(FIXTURES, `psd/${layer.id}.png`));
        assert.deepEqual(metrics.size, layer.size);
        assert.deepEqual(metrics.alpha_bounds, [0, 0, ...layer.size]);
        assert.equal(metrics.opaque_pixels, layer.size[0] * layer.size[1]);
      }
    } finally {
      await tools.close();
    }
  });

  test("a trimmed, rotated region samples exactly the source pixels it claims", async () => {
    assert.equal(fixtures.pixels.trimmed.mismatched_pixels, 0);
    const tools = await openAssembly();
    try {
      await importRecord(tools, {
        path: "atlas/character.json",
        sheet: "character",
        sheetPath: "atlas/character.png",
        prefix: "char",
      });
      const document = await tools.snapshot();
      const attachments = attachmentsOf(document);
      for (const [asset, expected] of Object.entries(fixtures.placements.trimmed)) {
        const entry = attachments.get(`char.${asset}`);
        assert.ok(entry, `char.${asset} was placed`);
        assert.equal(entry.attachment.kind.asset, "character");
        assertPlacement(entry.attachment, expected, asset);
      }

      // The tool's own decode of each region agrees with the Python alpha bounds
      // and opaque pixel count of the independent source image.
      const regions = await tools.call("animator_atlas", {
        operation: "regions",
        path: "atlas/character.json",
        limit: 64,
      });
      assert.equal(regions.ok, true, JSON.stringify(regions));
      assert.equal(regions.rows.length, 6);
      assert.equal(
        regions.rows.filter((row) => row.rotated === 90 || row.rotated === 270).length,
        2,
      );
      for (const row of regions.rows) {
        const part = fixtures.parts.find((entry) => entry.asset === row.asset);
        assert.deepEqual(row.trim, {
          x: part.opaque[0],
          y: part.opaque[1],
          width: part.opaque[2],
          height: part.opaque[3],
        });
        assert.deepEqual(row.alpha.bbox, part.opaque);
        const metrics = python("metrics", join(FIXTURES, `parts/${part.asset}.png`));
        assert.equal(row.alpha.opaque, metrics.opaque_pixels);
        assert.equal(
          row.alpha.coverage,
          Number((metrics.opaque_pixels / (part.size[0] * part.size[1])).toFixed(4)),
        );
      }
    } finally {
      await tools.close();
    }
  });

  test("repacking with trim, a quarter turn and a new pivot keeps the visible pose", async () => {
    assert.equal(fixtures.pixels.flat.mismatched_pixels, 0);
    const tools = await openAssembly();
    try {
      await importRecord(tools, {
        path: "atlas/character-flat.json",
        sheet: "character",
        sheetPath: "atlas/character-flat.png",
        prefix: "char",
      });
      const flat = attachmentsOf(await tools.snapshot());
      const flatIds = [...flat.keys()].sort();
      const flatSlots = [...flat.values()].map((entry) => entry.slot).sort();

      // Where the untrimmed drawing puts each part's opaque artwork today.
      const before = new Map();
      for (const part of fixtures.parts) {
        const entry = flat.get(`char.${part.asset}`);
        assertPlacement(entry.attachment, fixtures.placements.flat[part.asset], `${part.asset} flat`);
        before.set(
          part.asset,
          worldRegionRect(entry.attachment, [
            entry.attachment.kind.region[0] + part.opaque[0],
            entry.attachment.kind.region[1] + part.opaque[1],
            part.opaque[2],
            part.opaque[3],
          ]),
        );
      }

      // Repack the same artwork: trimmed to the opaque sub-rect, one part turned
      // a quarter, another three, with the record pivot moved accordingly.
      const repacked = await importRecord(tools, {
        path: "atlas/character.json",
        sheet: "character",
        sheetPath: "atlas/character.png",
        prefix: "char",
      });
      assert.equal(repacked.reply.document.revision, 2, "one revision for the repack");

      const rotated = attachmentsOf(await tools.snapshot());
      assert.deepEqual([...rotated.keys()].sort(), flatIds, "attachment ids stay stable");
      assert.deepEqual(
        [...rotated.values()].map((entry) => entry.slot).sort(),
        flatSlots,
        "slot bindings stay stable",
      );
      for (const part of fixtures.parts) {
        const entry = rotated.get(`char.${part.asset}`);
        assertPlacement(entry.attachment, fixtures.placements.trimmed[part.asset], `${part.asset} trimmed`);
        assertRect(
          worldRect(entry.attachment),
          before.get(part.asset),
          `${part.asset} keeps its place`,
        );
      }

      await undo(tools);
      const restored = attachmentsOf(await tools.snapshot());
      for (const part of fixtures.parts) {
        assertPlacement(
          restored.get(`char.${part.asset}`).attachment,
          fixtures.placements.flat[part.asset],
          `${part.asset} restored`,
        );
      }
    } finally {
      await tools.close();
    }
  });

  test("a crop, an attachment lock and one undo stay atomic", async () => {
    const tools = await openAssembly();
    try {
      await importRecord(tools, {
        path: "atlas/character.json",
        sheet: "character",
        sheetPath: "atlas/character.png",
        prefix: "char",
      });
      const head = fixtures.parts.find((part) => part.asset === "head");
      const before = attachmentsOf(await tools.snapshot()).get("char.head").attachment;
      // The crop rectangle is expressed in the attachment's current region, so
      // it is the source opaque rect shifted into the visible cell.
      const kept = [
        before.kind.region[0] + 2,
        before.kind.region[1] + 2,
        head.opaque[2] - 4,
        head.opaque[3] - 4,
      ];
      const keptWorld = worldRegionRect(before, kept);

      await apply(tools, [{ type: "set_locked_attachments", attachments: ["char.head"] }]);
      const refused = await refusal(tools, "animator_apply", {
        base_revision: tools.revision,
        command: {
          type: "crop_image_attachment_region",
          slot: "head",
          attachment: "char.head",
          region: kept,
        },
      });
      assert.equal(refused.ok, false, "a locked attachment refuses a crop");
      assert.match(JSON.stringify(refused), /locked/);
      assert.equal(await liveRevision(tools), tools.revision, "nothing was written");

      // Unlock and crop in one revision: the lock edit and its reversal are
      // independent of the later crop revision.
      await undo(tools);
      assert.deepEqual(
        attachmentsOf(await tools.snapshot()).get("char.head").attachment,
        before,
      );

      await apply(tools, [
        {
          type: "crop_image_attachment_region",
          slot: "head",
          attachment: "char.head",
          region: kept,
        },
      ]);
      const after = attachmentsOf(await tools.snapshot()).get("char.head").attachment;
      assert.deepEqual(after.kind.region, kept, "the crop samples exactly the kept rect");
      assertRect(worldRect(after), keptWorld, "the crop keeps the kept pixels in place");

      await undo(tools);
      assert.deepEqual(
        attachmentsOf(await tools.snapshot()).get("char.head").attachment,
        before,
        "one undo restores the uncropped attachment",
      );
    } finally {
      await tools.close();
    }
  });

  test("an asset lock refuses the whole sheet write and leaves the record alone", async () => {
    const tools = await openAssembly();
    try {
      await importRecord(tools, {
        path: "atlas/character-flat.json",
        sheet: "character",
        sheetPath: "atlas/character-flat.png",
        prefix: "char",
      });
      const original = attachmentsOf(await tools.snapshot()).get("char.head").attachment;
      const recordBytes = await readFile(join(tools.root, "atlas/character.json"), "utf8");

      await apply(tools, [{ type: "set_locked_assets", assets: ["character"] }]);
      const refused = await refusal(tools, "animator_atlas", {
        operation: "apply",
        path: "atlas/character.json",
        base_revision: tools.revision,
        sheet: "character",
        sheet_path: "atlas/character.png",
        skin: "default",
        changes: [{ kind: "adjust", asset: "head", x: 1, y: 1 }],
        placements: [{ attachment: "char.head", slot: "head", asset: "head" }],
      });
      assert.equal(refused.ok, false, "a locked sheet refuses its remapping");
      assert.match(JSON.stringify(refused), /locked/);
      assert.equal(await liveRevision(tools), tools.revision);
      assert.deepEqual(attachmentsOf(await tools.snapshot()).get("char.head").attachment, original);
      assert.deepEqual(await readFile(join(tools.root, "atlas/character.json"), "utf8"), recordBytes);

      await undo(tools);
      const unlocked = await importRecord(tools, {
        path: "atlas/character.json",
        sheet: "character",
        sheetPath: "atlas/character.png",
        prefix: "char",
      });
      assert.equal(unlocked.reply.document.revision, tools.revision);
    } finally {
      await tools.close();
    }
  });

  test("draw order is editable without moving artwork or identity", async () => {
    const tools = await openAssembly();
    try {
      await importRecord(tools, {
        path: "atlas/character.json",
        sheet: "character",
        sheetPath: "atlas/character.png",
        prefix: "char",
      });
      const before = await tools.snapshot();
      const beforeAttachments = attachmentsOf(before);

      const patched = await tools.call("animator_patch", {
        base_revision: tools.revision,
        operations: [{ op: "update", kind: "slot", id: "head", fields: { draw_order: 20 } }],
      });
      assert.equal(patched.ok, true, JSON.stringify(patched));
      tools.revision = patched.revision;

      const after = await tools.snapshot();
      assert.equal(after.slots.find((slot) => slot.id === "head").draw_order, 20);
      assert.deepEqual(
        [...attachmentsOf(after).entries()].map(([id, entry]) => [id, entry.attachment]),
        [...beforeAttachments.entries()].map(([id, entry]) => [id, entry.attachment]),
        "a draw-order edit leaves every attachment byte-identical",
      );

      await undo(tools);
      assert.equal(
        (await tools.snapshot()).slots.find((slot) => slot.id === "head").draw_order,
        before.slots.find((slot) => slot.id === "head").draw_order,
      );
    } finally {
      await tools.close();
    }
  });

  test("compact attachment discovery pages by asset, slot and id", async () => {
    const tools = await openAssembly();
    try {
      await importRecord(tools, {
        path: "atlas/character.json",
        sheet: "character",
        sheetPath: "atlas/character.png",
        prefix: "char",
      });
      const document = await tools.snapshot();
      const expected = [...attachmentsOf(document).entries()].map(([id]) => id).sort();

      // One bounded page replaces a whole-document snapshot: every row names
      // its slot, skin, asset, region, pivot and the quad it draws.
      const full = await tools.call("animator_select", { kinds: ["attachment"] });
      assert.equal(full.ok, true, JSON.stringify(full));
      assert.deepEqual(full.targets.map((target) => target.id).sort(), expected);
      const head = full.targets.find((target) => target.id === "char.head");
      assert.equal(head.slot, "head");
      assert.equal(head.skin, "default");
      assert.equal(head.type, "image");
      assert.equal(head.asset, "character");
      assert.deepEqual(head.region, fixtures.placements.trimmed.head.region);
      assert.deepEqual(head.size, {
        x: fixtures.placements.trimmed.head.size_px[0],
        y: fixtures.placements.trimmed.head.size_px[1],
      });
      assert.equal(head.quad.length, 4);

      // `asset` narrows to one sheet and `slot` to one slot, independently.
      const byAsset = await tools.call("animator_select", {
        kinds: ["attachment"],
        asset: "character",
      });
      assert.equal(byAsset.ok, true, JSON.stringify(byAsset));
      assert.ok(byAsset.targets.every((target) => target.asset === "character"));
      assert.equal(byAsset.targets.length, fixtures.parts.length);

      const bySlot = await tools.call("animator_select", {
        kinds: ["attachment"],
        slot: "arm.R",
      });
      assert.equal(bySlot.ok, true, JSON.stringify(bySlot));
      assert.deepEqual(bySlot.targets.map((target) => target.id), ["char.arm.R"]);

      const byId = await tools.call("animator_select", {
        kinds: ["attachment"],
        ids: ["char.leg.L"],
      });
      assert.equal(byId.ok, true, JSON.stringify(byId));
      assert.equal(byId.targets.length, 1);
      assert.ok(close(byId.targets[0].pivot.rotation_rad, (3 * Math.PI) / 2));

      // A page is bounded and reports a cursor for the rest.
      const firstPage = await tools.call("animator_select", {
        kinds: ["attachment"],
        limit: 2,
      });
      assert.equal(firstPage.ok, true, JSON.stringify(firstPage));
      assert.equal(firstPage.targets.length, 2);
      assert.equal(firstPage.truncated, true);
      assert.equal(typeof firstPage.next_cursor, "string");
      const secondPage = await tools.call("animator_select", {
        kinds: ["attachment"],
        limit: 4,
        cursor: firstPage.next_cursor,
      });
      assert.equal(secondPage.ok, true, JSON.stringify(secondPage));
      const paged = [...firstPage.targets, ...secondPage.targets].map((target) => target.id);
      assert.equal(new Set(paged).size, paged.length, "pages never overlap");
      assert.equal(await liveRevision(tools), tools.revision, "reads write nothing");
    } finally {
      await tools.close();
    }
  });

  test("slot reassignment keeps the record, identity and undo", async () => {
    const tools = await openAssembly();
    try {
      await importRecord(tools, {
        path: "atlas/character.json",
        sheet: "character",
        sheetPath: "atlas/character.png",
        prefix: "char",
      });
      const before = attachmentsOf(await tools.snapshot()).get("char.head");
      const patched = await tools.call("animator_patch", {
        base_revision: tools.revision,
        operations: [
          { op: "update", kind: "attachment", id: "char.head", fields: { slot: "back" } },
        ],
      });
      assert.equal(patched.ok, true, JSON.stringify(patched));
      tools.revision = patched.revision;

      const after = attachmentsOf(await tools.snapshot()).get("char.head");
      assert.equal(after.slot, "back");
      assert.equal(after.attachment.id, before.attachment.id);
      assert.deepEqual(after.attachment.kind, before.attachment.kind, "geometry survives");
      assert.deepEqual(after.attachment.pivot, before.attachment.pivot);

      // The clip that names the attachment still names it after the move.
      const selected = await tools.call("animator_select", {
        kinds: ["attachment"],
        ids: ["char.head"],
      });
      assert.equal(selected.targets[0].slot, "back");

      await undo(tools);
      assert.equal(attachmentsOf(await tools.snapshot()).get("char.head").slot, "head");
    } finally {
      await tools.close();
    }
  });

  test("slot order is one patch, one revision and one undo", async () => {
    const tools = await openAssembly();
    try {
      const before = await tools.snapshot();
      const beforeAttachments = [...attachmentsOf(before).entries()].map(([id, entry]) => [id, entry.attachment]);
      const reversed = [...before.slots]
        .sort((left, right) => right.draw_order - left.draw_order)
        .map((slot) => slot.id);
      const patched = await tools.call("animator_patch", {
        base_revision: tools.revision,
        operations: [{ op: "set_slot_order", order: reversed }],
      });
      assert.equal(patched.ok, true, JSON.stringify(patched));
      tools.revision = patched.revision;

      const after = await tools.snapshot();
      const ordered = [...after.slots].sort((left, right) => left.draw_order - right.draw_order);
      assert.deepEqual(ordered.map((slot) => slot.id), reversed);
      assert.deepEqual(
        ordered.map((slot) => slot.draw_order),
        reversed.map((_id, index) => index),
        "draw order is dense",
      );
      assert.deepEqual(
        [...attachmentsOf(after).entries()].map(([id, entry]) => [id, entry.attachment]),
        beforeAttachments,
        "a slot order edit moves no attachment byte",
      );

      await undo(tools);
      const restored = await tools.snapshot();
      assert.deepEqual(
        [...restored.slots]
          .sort((left, right) => left.draw_order - right.draw_order)
          .map((slot) => slot.id),
        [...before.slots]
          .sort((left, right) => left.draw_order - right.draw_order)
          .map((slot) => slot.id),
      );
    } finally {
      await tools.close();
    }
  });

  test("a placement-only apply writes no dummy change and keeps record bytes", async () => {
    const tools = await openAssembly();
    try {
      const recordPath = join(tools.root, "atlas/character.json");
      const beforeBytes = await readFile(recordPath, "utf8");
      const preview = await importRecord(tools, {
        path: "atlas/character.json",
        sheet: "character",
        sheetPath: "atlas/character.png",
        prefix: "char",
        preview: true,
      });
      assert.equal(preview.reply.preview, true);
      assert.equal(preview.reply.applied, false);
      assert.deepEqual(preview.reply.changes, []);
      assert.equal(await liveRevision(tools), tools.revision, "preview writes nothing");
      assert.equal(await readFile(recordPath, "utf8"), beforeBytes, "preview keeps the record");

      const applied = await importRecord(tools, {
        path: "atlas/character.json",
        sheet: "character",
        sheetPath: "atlas/character.png",
        prefix: "char",
      });
      assert.equal(applied.reply.applied, true);
      assert.deepEqual(applied.reply.changes, []);
      assert.equal(await readFile(recordPath, "utf8"), beforeBytes, "the record is unchanged");
      const attachments = attachmentsOf(await tools.snapshot());
      for (const [asset, expected] of Object.entries(fixtures.placements.trimmed)) {
        assertPlacement(attachments.get(`char.${asset}`).attachment, expected, asset);
      }
    } finally {
      await tools.close();
    }
  });

  test("a pivot change keeps the visible artwork in place", async () => {
    const tools = await openAssembly();
    try {
      await importRecord(tools, {
        path: "atlas/character.json",
        sheet: "character",
        sheetPath: "atlas/character.png",
        prefix: "char",
      });
      const document = await tools.snapshot();
      const head = attachmentsOf(document).get("char.head").attachment;
      const beforeRect = worldRect(head);
      const part = fixtures.parts.find((entry) => entry.asset === "head");
      const source = part.size;
      const region = head.kind.region;
      const turns = Math.round(head.pivot.rotation_rad / (Math.PI / 2));
      // Move the pivot within the untrimmed source: the placement command
      // derives the offset and size from the new pivot, so the drawn quad is
      // unchanged while the pivot offset is different.
      const newPivot = [source[0] / 4, (source[1] * 3) / 4];
      const preview = await tools.call("animator_apply", {
        base_revision: tools.revision,
        preview: true,
        command: {
          type: "set_image_attachment_placement",
          slot: "head",
          attachment: "char.head",
          region,
          source,
          pivot: newPivot,
          turns,
          scale: 1,
        },
      });
      assert.equal(preview.ok, true, JSON.stringify(preview));
      assert.equal(await liveRevision(tools), tools.revision, "preview writes nothing");
      assert.deepEqual(
        attachmentsOf(await tools.snapshot()).get("char.head").attachment,
        head,
        "a preview keeps the attachment",
      );

      await apply(tools, [
        {
          type: "set_image_attachment_placement",
          slot: "head",
          attachment: "char.head",
          region,
          source,
          pivot: newPivot,
          turns,
          scale: 1,
        },
      ]);
      const placed = attachmentsOf(await tools.snapshot()).get("char.head").attachment;
      // The command derives the offset from the untrimmed source and the new
      // pivot, so the caller passes source-space numbers only.
      assert.ok(close(placed.pivot.offset.x, source[0] / 2 - newPivot[0]));
      assert.ok(close(placed.pivot.offset.y, newPivot[1] - source[1] / 2));
      assert.deepEqual(placed.kind.region, region);
      assert.ok(close(placed.kind.size.x, region[2]));
      assert.ok(close(placed.kind.size.y, region[3]));
      assert.ok(close(placed.pivot.rotation_rad, (turns * Math.PI) / 2));
      assert.notDeepEqual(placed.pivot.offset, head.pivot.offset);
      assert.deepEqual(placed.kind.region, head.kind.region);
      assert.deepEqual(placed.kind.size, head.kind.size);

      await undo(tools);
      assert.deepEqual(attachmentsOf(await tools.snapshot()).get("char.head").attachment, head);
    } finally {
      await tools.close();
    }
  });

  test("save and reopen keep the assembled character", async () => {
    const tools = await openAssembly();
    try {
      await importRecord(tools, {
        path: "atlas/character.json",
        sheet: "character",
        sheetPath: "atlas/character.png",
        prefix: "char",
      });
      await apply(tools, [
        { type: "set_attachment_slot", slot: "head", attachment: "char.head", target_slot: "back" },
      ]);
      const ordered = [...(await tools.snapshot()).slots]
        .sort((left, right) => right.draw_order - left.draw_order)
        .map((slot) => slot.id);
      await apply(tools, [{ type: "set_slot_draw_order", order: ordered }]);
      const assembled = await tools.snapshot();
      const placements = [...attachmentsOf(assembled).entries()].map(([id, entry]) => [
        id,
        entry.slot,
        entry.attachment,
      ]);

      const saved = await tools.call("animator_project", {
        operation: "save",
        base_revision: tools.revision,
        overwrite: true,
      });
      assert.equal(saved.ok, true, JSON.stringify(saved));
      tools.revision = saved.revision ?? tools.revision;

      const reopenedReply = await tools.call("animator_project", {
        operation: "open",
        path: "animator.json",
      });
      assert.equal(reopenedReply.ok, true, JSON.stringify(reopenedReply));
      tools.revision = reopenedReply.revision;
      const reopened = await tools.snapshot();
      assert.deepEqual(
        [...attachmentsOf(reopened).entries()].map(([id, entry]) => [id, entry.slot, entry.attachment]),
        placements,
        "every attachment, slot binding and placement survives save and reopen",
      );
      assert.deepEqual(
        [...reopened.slots]
          .sort((left, right) => left.draw_order - right.draw_order)
          .map((slot) => slot.id),
        ordered,
        "the draw order survives save and reopen",
      );

      const selected = await tools.call("animator_select", { kinds: ["attachment"] });
      assert.equal(selected.ok, true, JSON.stringify(selected));
      assert.equal(selected.targets.length, placements.length);
    } finally {
      await tools.close();
    }
  });
});
