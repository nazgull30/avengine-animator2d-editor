//! Independent skeleton-editing fixtures and checks against the committed
//! assembly checkpoint.
//!
//! The audit covers the operations a rig editor really performs on joints,
//! chains, limbs, bound parts and pivots: what exists as a shared command, what
//! only exists as a whole-document write, and what does not exist at all.
//!
//! Fixtures and expected numbers come from `fixtures/skeleton/rigs.py`, which
//! composes every world matrix with its own arithmetic from plain numbers, so
//! neither half imports what it checks. Three rig families are covered: a rigid
//! axis-aligned mechanical limb, an organic spine with non-uniform scale and a
//! joint that drops rotation inheritance, and an asymmetric biped whose left and
//! right limbs differ in length, angle and artwork.
//!
//! Checks:
//!
//! * the rest pose and every bound attachment world match the independent
//!   matrices at time zero of a trackless clip;
//! * a patch-created joint and the editor's `replace_document` placement agree
//!   with independent numbers, and one undo removes each;
//! * chain parenting with `set_node_parent` keeps the moved subtree's rest pose,
//!   refuses cycles, missing parents and locked bones atomically, and undoes as
//!   one step;
//! * a joint edit with the editor's bound or unbound rest flag writes the pose
//!   the numbers say and leaves `rest` alone when unbound;
//! * mirroring the base pose rewrites only `local`, so `rest` and the clip stay
//!   byte-identical while every world matches the independent mirror;
//! * creating a part binds it at the pivot the numbers say without moving the
//!   rest pose; a pivot edit moves only the artwork;
//! * locks refuse joint, mirror and pivot writes atomically, and the gaps that
//!   remain are asserted as today's refusals.
//!
//! Run with: node --test animator/mcp/tests/standalone-skeleton-editing.mjs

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
const PY = join(here, "fixtures/skeleton/rigs.py");
const FIXTURES = resolve(
  process.env.SKELETON_FIXTURE_ROOT ?? join(repo, "runs/skeleton-fixtures"),
);
const CLIP = "hold";
const TOLERANCE = 1e-9;
const AXES = ["m11", "m12", "m21", "m22", "tx", "ty"];

/** Run one fixture command and parse its JSON stdout. */
function fixture(...args) {
  const run = spawnSync("python3", [PY, ...args], { cwd: repo, encoding: "utf8" });
  assert.equal(run.status, 0, `${args[0]} failed: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

before(() => {
  fixture("build", FIXTURES);
});

/** One open project root driving the real standalone stdio server. */
async function openRig(rig) {
  const root = await mkdtemp(join(tmpdir(), "animator-skeleton-"));
  await cp(FIXTURES, root, { recursive: true });
  const document = JSON.parse(await readFile(join(root, `${rig}.json`), "utf8"));
  const server = await openMcpServer({
    env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
  });
  const tools = {
    rig,
    root,
    document,
    revision: 0,
    call: server.call,

    /** One reply envelope without throwing on a refusal. */
    async request(name, args) {
      const reply = await server.callRaw(name, args);
      const text = (reply.content ?? []).map((part) => part.text ?? "").join("\n");
      return { isError: reply.isError === true, body: JSON.parse(text) };
    },

    async apply(command) {
      const reply = await server.callRaw("animator_apply", {
        base_revision: tools.revision,
        command,
      });
      const text = (reply.content ?? []).map((part) => part.text ?? "").join("\n");
      const body = JSON.parse(text);
      if (!reply.isError) tools.revision = body.revision ?? tools.revision + 1;
      return { isError: reply.isError === true, body };
    },

    async undo() {
      const reply = await server.call("animator_undo", { base_revision: tools.revision });
      assert.equal(reply.ok, true, JSON.stringify(reply));
      tools.revision = reply.revision;
      return reply;
    },

    async snapshot() {
      const snapshot = await server.call("animator_inspect", { mode: "snapshot" });
      assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
      tools.revision = snapshot.revision;
      return snapshot.document;
    },

    async sample() {
      const sampled = await server.call("animator_sample", {
        clip: CLIP,
        skin: "default",
        time_s: 0,
      });
      assert.equal(sampled.ok, true, JSON.stringify(sampled));
      return sampled.sample;
    },

    async patch(operations) {
      const reply = await server.callRaw("animator_patch", {
        base_revision: tools.revision,
        operations,
      });
      const text = (reply.content ?? []).map((part) => part.text ?? "").join("\n");
      const body = JSON.parse(text);
      if (!reply.isError) tools.revision = body.revision ?? tools.revision + 1;
      return { isError: reply.isError === true, body };
    },

    async close() {
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
  const opened = await server.call("animator_project", {
    operation: "open",
    path: `${rig}.json`,
  });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  tools.revision = opened.revision;
  // The store omits default inheritance flags, so the committed form is the
  // canonical document every undo comparison uses.
  tools.document = await tools.snapshot();
  return tools;
}

async function withRig(rig, run) {
  const tools = await openRig(rig);
  try {
    await run(tools);
  } finally {
    await tools.close();
  }
}

/** Face ids of the node worlds one sample reports. */
function nodeWorlds(sample) {
  return new Map(sample.nodes.map((entry) => [entry.id, entry.world]));
}

/** Face ids of the default attachment worlds one sample reports. */
function slotWorlds(sample) {
  const out = new Map();
  for (const entry of sample.slots ?? []) out.set(entry.attachment_id, entry);
  return out;
}

function assertWorld(actual, expected, label) {
  for (const axis of AXES) {
    assert.ok(
      Math.abs(actual[axis] - expected[axis]) <= TOLERANCE,
      `${label} ${axis}: ${actual[axis]} != ${expected[axis]}`,
    );
  }
}

/** Compare one TRS transform field by field; the store omits zero shear. */
function assertTransform(actual, expected, label) {
  for (const axis of ["x", "y"]) {
    assert.ok(
      Math.abs(actual.translation[axis] - expected.translation[axis]) <= TOLERANCE,
      `${label} translation.${axis}`,
    );
    assert.ok(
      Math.abs(actual.scale[axis] - expected.scale[axis]) <= TOLERANCE,
      `${label} scale.${axis}`,
    );
    assert.ok(
      Math.abs((actual.shear?.[axis] ?? 0) - (expected.shear?.[axis] ?? 0)) <= TOLERANCE,
      `${label} shear.${axis}`,
    );
  }
  assert.ok(
    Math.abs(actual.rotation_rad - expected.rotation_rad) <= TOLERANCE,
    `${label} rotation_rad`,
  );
}

function assertWorlds(actual, expected, label) {
  for (const [id, world] of Object.entries(expected)) {
    assert.ok(actual.has(id), `${label} is missing ${id}`);
    assertWorld(actual.get(id), world, `${label} ${id}`);
  }
}

const clone = (value) => JSON.parse(JSON.stringify(value));

const withNodes = (document, nodes) => ({
  ...clone(document),
  skeleton: { ...clone(document.skeleton), nodes },
});

describe("skeleton editing fixtures", { concurrency: false }, () => {
  test("the rest pose and bound artwork match independent matrices", async () => {
    for (const rig of ["rigid", "organic", "asymmetric"]) {
      const expected = fixture("rest", rig);
      await withRig(rig, async (tools) => {
        const sample = await tools.sample();
        assertWorlds(nodeWorlds(sample), expected.local, `${rig} rest`);
        const slots = slotWorlds(sample);
        for (const [id, entry] of Object.entries(expected.attachments)) {
          assert.ok(slots.has(id), `${rig} sampled ${id}`);
          assertWorld(slots.get(id).attachment_world, entry.world, `${rig} ${id}`);
        }
      });
    }
  });

  test("a patch-created joint and the editor's placement agree with the fixture", async () => {
    const expected = fixture("place", "rigid", "fore", "1.2", "0.1", "0.5");
    await withRig("rigid", async (tools) => {
      const before = await tools.sample();
      const created = await tools.patch([
        { op: "create", kind: "node", value: expected.node },
      ]);
      assert.equal(created.isError, false, JSON.stringify(created.body));
      const after = await tools.sample();
      assertWorlds(nodeWorlds(after), expected.worlds, "patch placement");
      assertWorlds(nodeWorlds(before), fixture("rest", "rigid").local, "untouched rest");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), tools.document);
    });

    await withRig("rigid", async (tools) => {
      const nodes = [...tools.document.skeleton.nodes, expected.node];
      const placed = await tools.apply({
        type: "replace_document",
        document: withNodes(tools.document, nodes),
      });
      assert.equal(placed.isError, false, JSON.stringify(placed.body));
      assertWorlds(nodeWorlds(await tools.sample()), expected.worlds, "editor placement");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), tools.document);
    });
  });

  test("a joint edit binds or keeps the rest pose exactly as the editor flag says", async () => {
    const bound = fixture("edit", "organic", "spine", "0.7", "0.1", "20", "1.2", "0.8", "1");
    await withRig("organic", async (tools) => {
      const nodes = tools.document.skeleton.nodes.map((entry) =>
        entry.id === "spine" ? bound.node : entry,
      );
      const applied = await tools.apply({
        type: "replace_document",
        document: withNodes(tools.document, nodes),
      });
      assert.equal(applied.isError, false, JSON.stringify(applied.body));
      assertWorlds(nodeWorlds(await tools.sample()), bound.local, "bound joint");
      const spine = (await tools.snapshot()).skeleton.nodes.find(
        (entry) => entry.id === "spine",
      );
      assertTransform(spine.rest, bound.node.rest, "Copy local to rest binds the pose");
    });

    const loose = fixture("edit", "organic", "spine", "0.7", "0.1", "20", "1.2", "0.8", "0");
    await withRig("organic", async (tools) => {
      const nodes = tools.document.skeleton.nodes.map((entry) =>
        entry.id === "spine" ? loose.node : entry,
      );
      await tools.apply({
        type: "replace_document",
        document: withNodes(tools.document, nodes),
      });
      assertWorlds(nodeWorlds(await tools.sample()), loose.local, "unbound joint");
      const spine = (await tools.snapshot()).skeleton.nodes.find(
        (entry) => entry.id === "spine",
      );
      const original = tools.document.skeleton.nodes.find((entry) => entry.id === "spine");
      assertTransform(spine.rest, original.rest, "an unbound edit keeps rest");
    });
  });

  test("chain parenting keeps the subtree rest pose and undoes as one step", async () => {
    const cases = [
      { rig: "organic", node: "chest", parent: "root" },
      { rig: "asymmetric", node: "thigh.L", parent: "root" },
    ];
    for (const { rig, node, parent } of cases) {
      const expected = fixture("reparent", rig, node, parent);
      const rest = fixture("rest", rig);
      await withRig(rig, async (tools) => {
        const moved = await tools.apply({ type: "set_node_parent", node, parent });
        assert.equal(moved.isError, false, JSON.stringify(moved.body));
        const worlds = nodeWorlds(await tools.sample());
        assertWorlds(worlds, expected.worlds, `${rig} reparented subtree`);
        const untouched = Object.fromEntries(
          Object.entries(rest.local).filter(([id]) => !expected.moved.includes(id)),
        );
        assertWorlds(worlds, untouched, `${rig} untouched joints`);
        await tools.undo();
        assert.deepEqual(await tools.snapshot(), tools.document, `${rig} reparent undo`);
      });
    }
  });

  test("chain parenting refuses cycles, missing and locked parents atomically", async () => {
    await withRig("asymmetric", async (tools) => {
      const before = await tools.snapshot();
      const revision = tools.revision;
      for (const [command, code] of [
        [{ type: "set_node_parent", node: "hip", parent: "hip" }, "invalid_argument"],
        [{ type: "set_node_parent", node: "hip", parent: "shin.L" }, "invalid_argument"],
        [{ type: "set_node_parent", node: "thigh.L", parent: "ghost" }, "unknown_id"],
      ]) {
        const refused = await tools.apply(command);
        assert.equal(refused.isError, true, `${command.parent} was accepted`);
        assert.equal(refused.body.error.code, code, command.parent);
        assert.equal(tools.revision, revision, `${command.parent} advanced the revision`);
      }
      const locked = await tools.apply({
        type: "set_locked_bones",
        nodes: fixture("locks", "asymmetric").bones,
      });
      assert.equal(locked.isError, false, JSON.stringify(locked.body));
      const refusal = await tools.apply({
        type: "set_node_parent",
        node: "shin.L",
        parent: "root",
      });
      assert.equal(refusal.isError, true, "a locked bone was reparented");
      assert.equal(refusal.body.error.code, "invalid_argument");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), before, "refusals left no history");
    });
  });

  test("mirroring the base pose leaves rest and the clip untouched", async () => {
    const expected = fixture("mirror", "asymmetric", "x");
    await withRig("asymmetric", async (tools) => {
      const original = clone(tools.document);
      const applied = await tools.apply({
        type: "replace_document",
        document: withNodes(tools.document, expected.nodes),
      });
      assert.equal(applied.isError, false, JSON.stringify(applied.body));
      assertWorlds(nodeWorlds(await tools.sample()), expected.worlds, "mirrored rig");
      const mirrored = await tools.snapshot();
      for (const [index, node] of mirrored.skeleton.nodes.entries()) {
        assert.deepEqual(
          node.rest,
          original.skeleton.nodes[index].rest,
          `mirror kept ${node.id} rest`,
        );
        assertTransform(node.local, expected.nodes[index].local, `mirror wrote ${node.id} local`);
      }
      assert.deepEqual(mirrored.clips, original.clips, "mirror kept every clip key");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), original, "mirror undo");
    });
  });

  test("binding a part keeps the rest pose and lands on the independent pivot", async () => {
    const expected = fixture("bind", "rigid", "palm", "0.35", "0.25", "30", "0.9", "0.7");
    await withRig("rigid", async (tools) => {
      const rest = fixture("rest", "rigid");
      const created = await tools.apply({
        type: "create_image_attachment",
        slot: "palm",
        id: "bound.art",
        name: "Bound",
        asset: "part",
        region: [0, 0, 8, 8],
        pivot: expected.pivot,
        size: expected.size,
      });
      assert.equal(created.isError, false, JSON.stringify(created.body));
      // The editor selects the new default part through one whole-document write.
      const createdDocument = await tools.snapshot();
      const selected = await tools.apply({
        type: "replace_document",
        document: {
          ...createdDocument,
          slots: createdDocument.slots.map((slot) =>
            slot.id === "palm" ? { ...slot, default_attachment: "bound.art" } : slot,
          ),
        },
      });
      assert.equal(selected.isError, false, JSON.stringify(selected.body));
      const sample = await tools.sample();
      assertWorld(
        slotWorlds(sample).get("bound.art").attachment_world,
        expected.attachment_world,
        "bound part",
      );
      assertWorlds(nodeWorlds(sample), rest.local, "binding kept the rest pose");
      await tools.undo();
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), tools.document, "binding undo");
    });
  });

  test("a pivot edit moves only the artwork, on every rig", async () => {
    for (const rig of ["rigid", "organic", "asymmetric"]) {
      const document = fixture("document", rig);
      const slot = document.slots[0];
      const attachment = document.skins[0].slots[0].attachments[0];
      const rest = fixture("rest", rig);
      const expected = fixture("pivot", rig, attachment.id, "0.45", "-0.3", "55");
      await withRig(rig, async (tools) => {
        const applied = await tools.apply({
          type: "set_image_attachment_region",
          slot: slot.id,
          attachment: attachment.id,
          pivot: expected.pivot,
        });
        assert.equal(applied.isError, false, JSON.stringify(applied.body));
        const sample = await tools.sample();
        assertPivotWorld(sample, slot, attachment, expected.attachment_world, rig);
        assertWorlds(nodeWorlds(sample), rest.local, `${rig} pivot kept the rest pose`);
        const nodes = (await tools.snapshot()).skeleton.nodes;
        for (const node of nodes) {
          const before = tools.document.skeleton.nodes.find((entry) => entry.id === node.id);
          assert.deepEqual(node.rest, before.rest, `${rig} ${node.id} rest`);
        }
        await tools.undo();
        const restored = slotWorlds(await tools.sample()).get(attachment.id);
        assertWorld(restored.attachment_world, rest.attachments[attachment.id].world, `${rig} pivot undo`);
      });
    }
  });

  test("locks refuse joint, mirror and pivot writes atomically", async () => {
    await withRig("asymmetric", async (tools) => {
      const locks = fixture("locks", "asymmetric");
      const locked = await tools.apply({
        type: "batch",
        commands: [
          { type: "set_locked_bones", nodes: locks.bones },
          { type: "set_locked_attachments", attachments: locks.attachments },
        ],
      });
      assert.equal(locked.isError, false, JSON.stringify(locked.body));
      const lockedState = await tools.snapshot();
      const revision = tools.revision;
      const edited = fixture("edit", "asymmetric", "shin.L", "0.3", "0.2", "15", "1", "1", "0");
      for (const [command, code, label] of [
        [
          {
            type: "replace_document",
            document: withNodes(
              tools.document,
              tools.document.skeleton.nodes.map((entry) =>
                entry.id === "shin.L" ? edited.node : entry,
              ),
            ),
          },
          "invalid_argument",
          "joint edit",
        ],
        [
          {
            type: "set_image_attachment_region",
            slot: "shin.L",
            attachment: "shin.L.art",
            pivot: { offset: { x: 0.1, y: 0.1 }, rotation_rad: 0 },
          },
          "invalid_argument",
          "pivot",
        ],
      ]) {
        const refused = await tools.apply(command);
        assert.equal(refused.isError, true, `${label} ignored the lock`);
        assert.equal(refused.body.error.code, code, label);
        assert.equal(tools.revision, revision, `${label} advanced the revision`);
      }
      const update = await tools.apply({ type: "set_node_parent", node: "shin.L", parent: "root" });
      assert.equal(update.isError, true, "a locked joint was moved");
      assert.equal(tools.revision, revision, "locked joint advanced the revision");

      // A lock protects the bone record, not additions below it: today a child
      // joint may still be placed under a locked parent. The fixture README
      // records this as the gap the proposed add_node command must close.
      const child = await tools.patch([
        {
          op: "create",
          kind: "node",
          value: {
            id: "child_of_locked",
            name: "Child",
            parent: "shin.L",
            local: {
              translation: { x: 0.2, y: 0.1 },
              rotation_rad: 0,
              scale: { x: 1, y: 1 },
            },
            length: 0.3,
          },
        },
      ]);
      assert.equal(child.isError, false, "a child under a locked bone is accepted today");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), lockedState, "the refused writes kept history clean");
    });
  });

  test("the missing shared commands are still refused", async () => {
    await withRig("organic", async (tools) => {
      const before = await tools.snapshot();
      const command = await tools.apply({ type: "add_node", parent: "root" });
      assert.equal(command.isError, true, "an add_node command was accepted");
      assert.equal(command.body.error.code, "parse_error");
      const patch = await tools.patch([
        {
          op: "update",
          kind: "attachment",
          id: "head.art",
          fields: { pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 } },
        },
      ]);
      assert.equal(patch.isError, true, "an attachment patch was accepted");
      assert.equal(patch.body.error.code, "unknown_kind");
      assert.deepEqual(await tools.snapshot(), before, "refusals left the document intact");
    });
  });
});

// --- small helpers kept at the bottom so the checks read first ---------------

/** The default attachment world one slot reports after a pivot edit. */
function assertPivotWorld(sample, slot, attachment, expected, rig) {
  const entry = slotWorlds(sample).get(attachment.id);
  assert.ok(entry, `${rig} slot ${slot.id} still reports ${attachment.id}`);
  assertWorld(entry.attachment_world, expected, `${rig} pivot`);
}
