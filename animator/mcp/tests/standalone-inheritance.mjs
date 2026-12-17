// Focused standalone MCP checks for independent rotation and scale inheritance.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store and the real schema/runtime pair an
// agent reaches over this surface. The flags are authored and edited with the
// revisioned `set_node_inheritance` command, read back resolved by
// `animator_select`, and written canonically by `animator_patch`.
//
// Coverage:
//
//   1. every combination of the two flags composes the expected world transform
//      for a child of a rotated, translated and scaled parent;
//   2. a legacy document that omits both flags inherits both and round-trips
//      without adding them;
//   3. invalid input (unknown node, missing or non-boolean flags) is refused
//      without writing a revision;
//   4. undo, redo and a reopen round-trip preserve the flags and the sampled
//      pose.
//
// Run with: node --test animator/mcp/tests/standalone-inheritance.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const HALF_TURN = Math.PI / 2;

const transform = (translation, rotation_rad = 0, scale = { x: 1, y: 1 }) => ({
  translation,
  rotation_rad,
  scale,
});

const node = (id, parent, local) => ({
  id,
  name: id,
  parent,
  rest: local,
  local,
  length: null,
});

/// A parent rotated a quarter turn, scaled by two and moved to `(10, 0)`, with
/// one child a unit along its own `+X`.
const document = () => ({
  schema_version: 2,
  name: "inheritance_mcp",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: {
    nodes: [
      node("parent", null, transform({ x: 10, y: 0 }, HALF_TURN, { x: 2, y: 2 })),
      node("child", "parent", transform({ x: 1, y: 0 })),
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  clips: [],
  layers: [],
  constraints: [],
});

/// A legacy document: no node carries either flag.
const legacyDocument = () => {
  const authored = document();
  for (const entry of authored.skeleton.nodes) {
    delete entry.inherit_rotation;
    delete entry.inherit_scale;
  }
  return authored;
};

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

/// Read a refusal envelope, which the composed tool marks as an error result.
const bodyOf = (result) => JSON.parse(result.content[0].text);

/// Round one component and drop the negative zero a rotated frame can carry.
const round = (value) => {
  const rounded = Math.round(value * 1e9) / 1e9;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const QUARTER = round(HALF_TURN);

/// Round matrix components so an expected quadruple reads directly. The world
/// matrix maps `x' = m11 x + m12 y` and `y' = m21 x + m22 y`, so a rotation is
/// `atan2(m21, m11)` and the `+X` scale is the first column norm.
const place = (world) => [
  round(world.tx),
  round(world.ty),
  round(Math.atan2(world.m21, world.m11)),
  round(Math.hypot(world.m11, world.m21)),
];

describe("standalone inheritance flags", () => {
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

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));

  const apply = async (baseRevision, command) =>
    envelopeOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const setFlags = (revision, id, inherit_rotation, inherit_scale) =>
    apply(revision, {
      type: "set_node_inheritance",
      node: id,
      inherit_rotation,
      inherit_scale,
    });

  const childWorld = async () => {
    const sampled = envelopeOf(
      await tools.call("animator_sample", { skin: "default", time_s: 0 }),
    );
    return sampled.sample.nodes.find((entry) => entry.id === "child").world;
  };

  test("all four flag combinations compose the expected world transform", async () => {
    // Parent world: translation (10, 0), rotation 90 degrees, uniform scale 2.
    // The child sits one unit along its own +X, so each combination moves it by
    // the parent components the child actually inherits.
    const cases = [
      {
        flags: [true, true],
        expected: [10, 2, QUARTER, 2],
        note: "both inherited: full parent composition",
      },
      {
        flags: [false, true],
        expected: [12, 0, 0, 2],
        note: "rotation dropped, so the child axis stays on document +X",
      },
      {
        flags: [true, false],
        expected: [10, 1, QUARTER, 1],
        note: "scale dropped, so the unit offset is not stretched",
      },
      {
        flags: [false, false],
        expected: [11, 0, 0, 1],
        note: "nothing inherited but the parent origin",
      },
    ];
    let revision = 0;
    for (const { flags, expected, note } of cases) {
      const applied = await setFlags(revision, "child", flags[0], flags[1]);
      assert.deepEqual(applied, { ok: true, revision: revision + 1 }, note);
      revision += 1;
      assert.deepEqual(place(await childWorld()), expected, note);

      // Inspection resolves the stored flags instead of echoing an omission.
      const selected = envelopeOf(
        await tools.call("animator_select", { kinds: ["node"] }),
      );
      const child = selected.targets.find((target) => target.id === "child");
      assert.equal(child.inherit_rotation, flags[0], note);
      assert.equal(child.inherit_scale, flags[1], note);
    }

    // A flag pair set back to true is stored canonically: the schema omits it.
    assert.deepEqual(await setFlags(revision, "child", true, true), {
      ok: true,
      revision: revision + 1,
    });
    const { document: saved } = await snapshot();
    const child = saved.skeleton.nodes.find((entry) => entry.id === "child");
    assert.equal(child.inherit_rotation, undefined);
    assert.equal(child.inherit_scale, undefined);
  });

  test("a legacy document inherits both flags and round-trips unchanged", async () => {
    envelopeOf(await tools.call("animator_open", { content: JSON.stringify(legacyDocument()) }));
    const { document: saved } = await snapshot();
    const legacyChild = saved.skeleton.nodes.find((entry) => entry.id === "child");
    assert.equal(Object.hasOwn(legacyChild, "inherit_rotation"), false);
    assert.equal(Object.hasOwn(legacyChild, "inherit_scale"), false);
    assert.deepEqual(place(await childWorld()), [10, 2, QUARTER, 2]);

    const selected = envelopeOf(await tools.call("animator_select", { kinds: ["node"] }));
    for (const target of selected.targets) {
      assert.equal(target.inherit_rotation, true, "an omitted flag reads back as inherited");
      assert.equal(target.inherit_scale, true, "an omitted flag reads back as inherited");
    }
  });

  test("invalid input is refused without writing a revision", async () => {
    const unknown = bodyOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: {
          type: "set_node_inheritance",
          node: "missing",
          inherit_rotation: false,
          inherit_scale: false,
        },
      }),
    );
    assert.equal(unknown.ok, false);
    assert.equal(unknown.revision, 0);
    assert.equal(unknown.error.code, "unknown_id");
    assert.match(unknown.error.message, /missing/);

    for (const command of [
      { type: "set_node_inheritance", node: "child", inherit_rotation: false },
      {
        type: "set_node_inheritance",
        node: "child",
        inherit_rotation: "no",
        inherit_scale: true,
      },
    ]) {
      const refused = bodyOf(
        await tools.call("animator_apply", { base_revision: 0, command }),
      );
      assert.equal(refused.ok, false);
      assert.equal(refused.revision, 0);
      assert.equal(refused.error.code, "parse_error");
    }

    // Nothing was staged, so undo still has no history entry and the sampled
    // pose is the authored one.
    const undo = bodyOf(await tools.call("animator_undo", { base_revision: 0 }));
    assert.equal(undo.error.code, "invalid_argument");
    assert.equal(undo.error.message, "nothing to undo");
    assert.deepEqual(place(await childWorld()), [10, 2, QUARTER, 2]);
  });

  test("undo, redo and reopen preserve the flags and the sampled pose", async () => {
    assert.deepEqual(await setFlags(0, "child", false, true), { ok: true, revision: 1 });
    const flagged = await childWorld();
    assert.deepEqual(place(flagged), [12, 0, 0, 2]);

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 1 }));
    assert.deepEqual(undone, { ok: true, revision: 2 });
    assert.deepEqual(place(await childWorld()), [10, 2, QUARTER, 2]);

    const redone = envelopeOf(await tools.call("animator_redo", { base_revision: 2 }));
    assert.deepEqual(redone, { ok: true, revision: 3 });
    assert.deepEqual(place(await childWorld()), [12, 0, 0, 2]);

    // A snapshot round-trips through `animator_open` and still samples the
    // flagged pose, so persistence keeps the authored pair.
    const saved = (await snapshot()).document;
    const reopened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(saved) }),
    );
    assert.equal(reopened.revision, 0);
    assert.deepEqual(place(await childWorld()), [12, 0, 0, 2]);
    const { document: reloaded } = await snapshot();
    const child = reloaded.skeleton.nodes.find((entry) => entry.id === "child");
    assert.equal(child.inherit_rotation, false);
    // A flag left at true stays omitted, so the pair survives canonical form.
    assert.equal(Object.hasOwn(child, "inherit_scale"), false);
  });

  test("animator_patch writes and clears the flags in canonical form", async () => {
    const patched = envelopeOf(
      await tools.call("animator_patch", {
        base_revision: 0,
        operations: [
          {
            op: "update",
            kind: "node",
            id: "child",
            fields: { inherit_rotation: false, inherit_scale: false },
          },
        ],
      }),
    );
    assert.equal(patched.ok, true);
    assert.equal(patched.revision, 1);
    assert.deepEqual(place(await childWorld()), [11, 0, 0, 1]);

    // Re-enabling stores nothing, so the node returns to the legacy shape.
    envelopeOf(
      await tools.call("animator_patch", {
        base_revision: 1,
        operations: [
          {
            op: "update",
            kind: "node",
            id: "child",
            fields: { inherit_rotation: true, inherit_scale: true },
          },
        ],
      }),
    );
    const { document: saved } = await snapshot();
    const child = saved.skeleton.nodes.find((entry) => entry.id === "child");
    assert.equal(Object.hasOwn(child, "inherit_rotation"), false);
    assert.equal(Object.hasOwn(child, "inherit_scale"), false);
    assert.deepEqual(place(await childWorld()), [10, 2, QUARTER, 2]);
  });
});
