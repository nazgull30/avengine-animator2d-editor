// Focused standalone MCP checks for per-slot blend modes.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store, the real schema validator and the
// real runtime sampler an agent reaches over this surface. A slot is authored
// and edited through the targeted `animator_patch` surface (one atomic
// `replace_document`), inspected through `animator_select`, and observed
// resolved through `animator_sample`.
//
// Coverage:
//
//   1. every mode reaches sampled slots and drawables through the real runtime;
//   2. `normal` is stored by omission, so a default slot keeps the legacy shape
//      and an authored `normal` clears the field again;
//   3. invalid modes are refused by the patch validator and by the schema
//      parser without writing a revision;
//   4. undo, redo and a reopen round-trip preserve the authored mode.
//
// Run with: node --test animator/mcp/tests/standalone-blend-mode.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const SLOT = "body";
const ATTACHMENT = "skin";
const MODES = ["normal", "additive", "multiply", "screen"];

const node = (id, parent) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length: null,
});

/// A schema v2 document with one image slot on the `base` layer.
const document = () => ({
  schema_version: 2,
  name: "blend_mode_mcp",
  units: { pixels_per_unit: 1 },
  skeleton: { nodes: [node("root", null)] },
  slots: [
    {
      id: SLOT,
      name: "Body",
      bone: "root",
      layer: "base",
      default_attachment: ATTACHMENT,
      draw_order: 0,
    },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: SLOT,
          attachments: [
            {
              id: ATTACHMENT,
              name: "Skin",
              pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
              kind: { kind: "image", asset: "hero_body", region: null, size: { x: 2, y: 2 } },
            },
          ],
        },
      ],
    },
  ],
  default_skin: "default",
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

/// A refusal envelope; patch refusals come back marked as error results.
const bodyOf = (result) => JSON.parse(result.content[0].text);

describe("standalone slot blend modes", () => {
  let store;
  let tools;

  before(async () => {
    store = await createStandalone();
    tools = composeTargets(store);
  });

  after(async () => {
    await tools.close();
  });

  beforeEach(async () => {
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(document()) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const patch = async (baseRevision, operations) =>
    envelopeOf(await tools.call("animator_patch", { base_revision: baseRevision, operations }));

  const updateMode = (revision, blend_mode) =>
    patch(revision, [{ op: "update", kind: "slot", id: SLOT, fields: { blend_mode } }]);

  const sample = async () =>
    envelopeOf(await tools.call("animator_sample", { skin: "default", time_s: 0 })).sample;

  const snapshotSlot = async () => {
    const { document: saved } = envelopeOf(
      await tools.call("animator_inspect", { mode: "snapshot" }),
    );
    return saved.slots.find((slot) => slot.id === SLOT);
  };

  const selectedSlot = async () => {
    const selected = envelopeOf(await tools.call("animator_select", { kinds: ["slot"] }));
    return selected.targets.find((target) => target.id === SLOT);
  };

  test("all four modes reach standalone slots and drawables", async () => {
    let revision = 0;
    for (const mode of MODES) {
      const patched = await updateMode(revision, mode);
      assert.equal(patched.ok, true, mode);
      assert.equal(patched.revision, revision + 1, mode);
      revision += 1;

      const sampled = await sample();
      assert.equal(sampled.slots.length, 1);
      assert.equal(sampled.drawables.length, 1);
      assert.equal(sampled.slots[0].blend_mode ?? "normal", mode, mode);
      assert.equal(sampled.drawables[0].blend_mode ?? "normal", mode, mode);

      // Inspection resolves the stored value instead of echoing an omission.
      assert.equal((await selectedSlot()).blend_mode, mode, mode);
    }

    // The last authored mode was `screen`, so the canonical document keeps it.
    assert.equal((await snapshotSlot()).blend_mode, "screen");
  });

  test("normal is stored by omission and round-trips as the default", async () => {
    // A freshly opened document never carries the field and samples as normal.
    assert.equal(Object.hasOwn(await snapshotSlot(), "blend_mode"), false);
    assert.equal((await selectedSlot()).blend_mode, "normal");
    const legacy = await sample();
    assert.equal(Object.hasOwn(legacy.slots[0], "blend_mode"), false);
    assert.equal(Object.hasOwn(legacy.drawables[0], "blend_mode"), false);

    // An explicit non-default mode is persisted, then explicitly cleared.
    assert.equal((await updateMode(0, "multiply")).revision, 1);
    assert.equal((await snapshotSlot()).blend_mode, "multiply");
    assert.equal((await updateMode(1, "normal")).revision, 2);
    assert.equal(Object.hasOwn(await snapshotSlot(), "blend_mode"), false);
    assert.equal(Object.hasOwn((await sample()).slots[0], "blend_mode"), false);
    assert.equal((await selectedSlot()).blend_mode, "normal");
  });

  test("a created slot carries an explicit mode and clears it again", async () => {
    const created = await patch(0, [
      {
        op: "create",
        kind: "slot",
        value: {
          id: "overlay",
          bone: "root",
          layer: "base",
          default_attachment: null,
          blend_mode: "additive",
        },
      },
    ]);
    assert.equal(created.ok, true);
    assert.equal(created.revision, 1);
    const stored = (await tools.call("animator_inspect", { mode: "snapshot" })).content[0].text;
    const overlay = JSON.parse(stored).document.slots.find((slot) => slot.id === "overlay");
    assert.equal(overlay.blend_mode, "additive");

    const selected = envelopeOf(await tools.call("animator_select", { kinds: ["slot"] }));
    assert.equal(
      selected.targets.find((target) => target.id === "overlay").blend_mode,
      "additive",
    );

    const cleared = await patch(1, [
      { op: "update", kind: "slot", id: "overlay", fields: { blend_mode: "normal" } },
    ]);
    assert.equal(cleared.ok, true);
    assert.equal(cleared.revision, 2);
    assert.equal(
      Object.hasOwn(
        JSON.parse((await tools.call("animator_inspect", { mode: "snapshot" })).content[0].text)
          .document.slots.find((slot) => slot.id === "overlay"),
        "blend_mode",
      ),
      false,
    );
  });

  test("invalid modes are refused without writing a revision", async () => {
    const refusedUpdate = bodyOf(
      await tools.call("animator_patch", {
        base_revision: 0,
        operations: [{ op: "update", kind: "slot", id: SLOT, fields: { blend_mode: "overlay" } }],
      }),
    );
    assert.equal(refusedUpdate.ok, false);
    assert.equal(refusedUpdate.revision, 0);
    assert.equal(refusedUpdate.error.code, "invalid_value");
    assert.match(refusedUpdate.error.message, /blend_mode/);
    assert.match(refusedUpdate.error.message, /additive, multiply, screen/);

    for (const blend_mode of ["overlay", 3, null]) {
      const refusedCreate = bodyOf(
        await tools.call("animator_patch", {
          base_revision: 0,
          operations: [
            {
              op: "create",
              kind: "slot",
              value: { id: "other", bone: "root", layer: "base", blend_mode },
            },
          ],
        }),
      );
      assert.equal(refusedCreate.ok, false);
      assert.equal(refusedCreate.revision, 0);
      assert.equal(refusedCreate.error.code, "invalid_value");
    }

    // The real schema parser rejects the same invalid mode in a whole document
    // replacement, so a hand-authored payload cannot bypass the patch check.
    const broken = document();
    broken.slots[0].blend_mode = "overlay";
    const refusedReplace = bodyOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: { type: "replace_document", document: broken },
      }),
    );
    assert.equal(refusedReplace.ok, false);
    assert.equal(refusedReplace.revision, 0);
    assert.equal(refusedReplace.error.code, "parse_error");
    assert.match(refusedReplace.error.message, /unknown variant `overlay`/);

    // Nothing was staged: undo still has no history entry and the slot samples
    // as the authored default.
    const undo = bodyOf(await tools.call("animator_undo", { base_revision: 0 }));
    assert.equal(undo.error.code, "invalid_argument");
    assert.equal(undo.error.message, "nothing to undo");
    assert.equal(Object.hasOwn((await sample()).slots[0], "blend_mode"), false);
  });

  test("undo, redo and reopen preserve the authored mode", async () => {
    assert.equal((await updateMode(0, "additive")).revision, 1);
    assert.equal((await updateMode(1, "screen")).revision, 2);
    assert.equal((await sample()).slots[0].blend_mode, "screen");

    assert.deepEqual(envelopeOf(await tools.call("animator_undo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    assert.equal((await sample()).slots[0].blend_mode, "additive");

    assert.deepEqual(envelopeOf(await tools.call("animator_redo", { base_revision: 3 })), {
      ok: true,
      revision: 4,
    });
    assert.equal((await sample()).drawables[0].blend_mode, "screen");

    // A snapshot round-trips through `animator_open` and still samples and
    // reports the authored mode, so persistence keeps it.
    const saved = JSON.parse(
      (await tools.call("animator_inspect", { mode: "snapshot" })).content[0].text,
    ).document;
    const reopened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(saved) }),
    );
    assert.equal(reopened.revision, 0);
    assert.equal((await sample()).slots[0].blend_mode, "screen");
    assert.equal((await selectedSlot()).blend_mode, "screen");
  });
});
