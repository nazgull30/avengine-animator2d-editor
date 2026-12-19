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
//! * the typed `set_node_pose` command binds or keeps the rest pose as asked,
//!   clears a length only on an explicit `null`, and `keep_world` preserves the
//!   direct children's sampled worlds even when a clip mask excludes the edited
//!   joint;
//! * `mirror_nodes` reflects a posed root and the locals the editor's rig mirror
//!   changes without reflecting an inherited child twice, keeps `rest` and the
//!   clip byte-identical, and re-binds `rest` on request;
//! * creating a part binds it at the pivot the numbers say without moving the
//!   rest pose, `set_slot_default_attachment` selects it atomically, and
//!   `set_attachment_pivot` moves only the artwork;
//! * locks refuse typed placement, pose, mirror and pivot writes atomically,
//!   real negative cases leave the revision untouched, and every accepted
//!   edit undoes as one step;
//! * the attachment patch operations reach the same creation and pivot store
//!   and refuse an unknown attachment without writing a revision.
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

  test("a joint pose edit binds or keeps the rest pose and can preserve its chain", async () => {
    const bound = fixture("edit", "organic", "spine", "0.7", "0.1", "20", "1.2", "0.8", "1");
    await withRig("organic", async (tools) => {
      const applied = await tools.apply({
        type: "set_node_pose",
        node: "spine",
        local: bound.node.local,
        rest: bound.node.rest,
      });
      assert.equal(applied.isError, false, JSON.stringify(applied.body));
      assertWorlds(nodeWorlds(await tools.sample()), bound.local, "bound joint");
      const spine = (await tools.snapshot()).skeleton.nodes.find(
        (entry) => entry.id === "spine",
      );
      assertTransform(spine.rest, bound.node.rest, "a rest write binds the pose");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), tools.document, "bound joint undo");
    });

    const loose = fixture("edit", "rigid", "fore", "1.2", "0.1", "20", "1.2", "1.2", "0");
    await withRig("rigid", async (tools) => {
      const beforeWorlds = nodeWorlds(await tools.sample());
      const children = tools.document.skeleton.nodes
        .filter((entry) => entry.parent === "fore")
        .map((entry) => entry.id);
      assert.ok(children.length > 0, "the rigid forearm has a child to preserve");
      const applied = await tools.apply({
        type: "set_node_pose",
        node: "fore",
        local: loose.node.local,
        keep_world: true,
      });
      assert.equal(applied.isError, false, JSON.stringify(applied.body));
      const afterWorlds = nodeWorlds(await tools.sample());
      assertWorld(afterWorlds.get("fore"), loose.local.fore, "unbound joint");
      for (const id of children) {
        assertWorld(afterWorlds.get(id), beforeWorlds.get(id), `keep_world ${id}`);
      }
      const fore = (await tools.snapshot()).skeleton.nodes.find(
        (entry) => entry.id === "fore",
      );
      assertTransform(fore.rest, loose.node.rest, "an unbound edit keeps rest");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), tools.document, "unbound joint undo");
    });
  });

  test("a length reset is distinct from an omitted length", async () => {
    await withRig("rigid", async (tools) => {
      const original = tools.document.skeleton.nodes.find((entry) => entry.id === "fore");
      assert.equal(typeof original.length, "number", "the rigid forearm has a length");
      const omitted = await tools.apply({ type: "set_node_pose", node: "fore" });
      assert.equal(omitted.isError, false, JSON.stringify(omitted.body));
      let fore = (await tools.snapshot()).skeleton.nodes.find((entry) => entry.id === "fore");
      assert.equal(fore.length, original.length, "an omitted length leaves the value");
      const cleared = await tools.apply({
        type: "set_node_pose",
        node: "fore",
        length: null,
      });
      assert.equal(cleared.isError, false, JSON.stringify(cleared.body));
      fore = (await tools.snapshot()).skeleton.nodes.find((entry) => entry.id === "fore");
      assert.equal(fore.length, null, "an explicit null clears the authored length");
      await tools.undo();
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), tools.document, "length reset undo");
    });
  });

  test("keep_world compensates a clip mask that excludes the edited joint", async () => {
    await withRig("organic", async (tools) => {
      const masked = clone(tools.document);
      masked.masks = [
        {
          id: "clip.spine",
          name: "",
          nodes: ["spine"],
          slots: [],
          invert: false,
        },
      ];
      const clip = masked.clips.find((entry) => entry.id === CLIP);
      clip.mask = "clip.spine";
      clip.transform_tracks = [
        {
          node: "spine",
          translation: [
            {
              time_s: 0.5,
              value: { x: 0.3, y: 0.1 },
              interpolation: { mode: "linear" },
            },
          ],
          rotation: [],
          scale: [],
        },
      ];
      const replaced = await tools.apply({ type: "replace_document", document: masked });
      assert.equal(replaced.isError, false, JSON.stringify(replaced.body));
      const replacedDocument = await tools.snapshot();
      const sampleChild = async (time_s) => {
        const reply = await tools.request("animator_sample", {
          clip: CLIP,
          skin: "default",
          time_s,
        });
        assert.equal(reply.isError, false, JSON.stringify(reply.body));
        return nodeWorlds(reply.body.sample).get("spine");
      };
      const baseBefore = nodeWorlds(await tools.sample()).get("spine");
      const clipBefore = await sampleChild(0.5);
      const edited = await tools.apply({
        type: "set_node_pose",
        node: "pelvis",
        local: {
          translation: { x: 0.1, y: 0.2 },
          rotation_rad: 0.2,
          scale: { x: 1, y: 1 },
        },
        keep_world: true,
      });
      assert.equal(edited.isError, false, JSON.stringify(edited.body));
      assertWorld(nodeWorlds(await tools.sample()).get("spine"), baseBefore, "masked base");
      assertWorld(await sampleChild(0.5), clipBefore, "masked clip");
      const after = await tools.snapshot();
      assert.deepEqual(after.masks, replacedDocument.masks, "the mask bytes stay identical");
      const tracks = after.clips.find((entry) => entry.id === CLIP).transform_tracks;
      assert.ok(
        !tracks.some((track) => track.node === "pelvis"),
        "the excluded joint gains no track",
      );
      assert.ok(
        tracks.some((track) => track.node === "spine" && track.translation.length > 0),
        "the allowed child gains the compensation key",
      );
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), replacedDocument, "masked pose undo");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), tools.document, "document replacement undo");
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

  test("whole-rig mirror reflects a posed root once through real stdio", async () => {
    await withRig("rigid", async (tools) => {
      const posed = clone(tools.document);
      const root = posed.skeleton.nodes.find((node) => node.id === "root");
      root.local = {
        translation: { x: 0.4, y: -0.2 },
        rotation_rad: 0.3,
        scale: { x: 1.2, y: 0.9 },
      };
      root.rest = clone(root.local);
      const replaced = await tools.apply({ type: "replace_document", document: posed });
      assert.equal(replaced.isError, false, JSON.stringify(replaced.body));
      const replacedDocument = await tools.snapshot();
      const beforeWorlds = nodeWorlds(await tools.sample());
      const childLocal = clone(
        replacedDocument.skeleton.nodes.find((node) => node.id === "upper").local,
      );
      const mirrored = await tools.apply({ type: "mirror_nodes", axis: "x" });
      assert.equal(mirrored.isError, false, JSON.stringify(mirrored.body));
      const after = await tools.snapshot();
      const rootAfter = after.skeleton.nodes.find((node) => node.id === "root");
      assert.deepEqual(rootAfter.local.translation, { x: -0.4, y: -0.2 });
      assert.ok(Math.abs(rootAfter.local.rotation_rad + 0.3) <= TOLERANCE);
      assert.deepEqual(rootAfter.local.scale, { x: -1.2, y: 0.9 });
      assert.deepEqual(
        after.skeleton.nodes.find((node) => node.id === "upper").local,
        childLocal,
        "an inherited child is not reflected twice",
      );
      const afterWorlds = nodeWorlds(await tools.sample());
      for (const [id, world] of beforeWorlds) {
        assertWorld(
          afterWorlds.get(id),
          {
            ...world,
            m11: -world.m11,
            m12: -world.m12,
            tx: -world.tx,
          },
          `whole-rig mirror ${id}`,
        );
      }
      const twice = await tools.apply({ type: "mirror_nodes", axis: "x" });
      assert.equal(twice.isError, false, JSON.stringify(twice.body));
      assert.deepEqual(
        await tools.snapshot(),
        replacedDocument,
        "two reflections restore the posed root",
      );
      await tools.undo();
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), replacedDocument, "mirror undo");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), tools.document, "replace undo");
    });
  });

  test("typed mirror rewrites the editor's reflected locals and keeps rest and clips", async () => {
    const expected = fixture("mirror", "organic", "x");
    await withRig("organic", async (tools) => {
      const original = clone(tools.document);
      const applied = await tools.apply({ type: "mirror_nodes", axis: "x" });
      assert.equal(applied.isError, false, JSON.stringify(applied.body));
      const mirrored = await tools.snapshot();
      for (const [index, node] of mirrored.skeleton.nodes.entries()) {
        const before = original.skeleton.nodes[index];
        if (node.id === "neck" || node.id === "root") {
          assertTransform(node.local, expected.nodes[index].local, `typed mirror wrote ${node.id} local`);
        } else {
          assert.deepEqual(node.local, before.local, `typed mirror left ${node.id} local`);
        }
        assert.deepEqual(node.rest, before.rest, `typed mirror kept ${node.id} rest`);
      }
      assert.deepEqual(mirrored.clips, original.clips, "typed mirror kept every clip key");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), original, "typed mirror undo");

      const rebound = await tools.apply({ type: "mirror_nodes", axis: "x", rest: "local" });
      assert.equal(rebound.isError, false, JSON.stringify(rebound.body));
      const after = await tools.snapshot();
      const neck = after.skeleton.nodes.find((node) => node.id === "neck");
      const expectedNeck = expected.nodes.find((node) => node.id === "neck");
      assertTransform(neck.rest, expectedNeck.local, "typed mirror re-binds the neck rest");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), original, "typed mirror rest undo");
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
      const selected = await tools.apply({
        type: "set_slot_default_attachment",
        slot: "palm",
        attachment: "bound.art",
      });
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
          type: "set_attachment_pivot",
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

  test("typed skeleton commands refuse real negative cases atomically", async () => {
    const local = {
      translation: { x: 0.1, y: 0.2 },
      rotation_rad: 0,
      scale: { x: 1, y: 1 },
    };
    const pivot = { offset: { x: 0, y: 0 }, rotation_rad: 0 };
    await withRig("asymmetric", async (tools) => {
      const before = await tools.snapshot();
      const revision = tools.revision;
      for (const [command, code, label] of [
        [{ type: "add_node", id: "shin.L", parent: "root", local }, "invalid_argument", "duplicate id"],
        [{ type: "add_node", id: "orphan", parent: "ghost", local }, "unknown_id", "unknown parent"],
        [{ type: "set_node_pose", node: "ghost", local }, "unknown_id", "unknown pose node"],
        [{ type: "mirror_nodes", axis: "x", nodes: ["ghost"] }, "unknown_id", "unknown mirror node"],
        [
          { type: "set_attachment_pivot", slot: "shin.L", attachment: "ghost", pivot },
          "unknown_id",
          "unknown pivot attachment",
        ],
        [
          { type: "set_slot_default_attachment", slot: "shin.L", attachment: "thigh.L.art" },
          "invalid_argument",
          "part outside the slot",
        ],
      ]) {
        const refused = await tools.apply(command);
        assert.equal(refused.isError, true, `${label} was accepted`);
        assert.equal(refused.body.error.code, code, label);
        assert.equal(tools.revision, revision, `${label} advanced the revision`);
      }

      const locks = fixture("locks", "asymmetric");
      const locked = await tools.apply({
        type: "batch",
        commands: [
          { type: "set_locked_bones", nodes: locks.bones },
          { type: "set_locked_attachments", attachments: locks.attachments },
        ],
      });
      assert.equal(locked.isError, false, JSON.stringify(locked.body));
      const lockedRevision = tools.revision;
      const rig = fixture("document", "asymmetric");
      const attachment = locks.attachments[0];
      const owner = rig.skins
        .flatMap((skin) => skin.slots)
        .find((group) => group.attachments.some((entry) => entry.id === attachment));
      assert.ok(owner, `locked attachment ${attachment} belongs to a slot`);
      for (const [command, label] of [
        [{ type: "add_node", id: "locked_child", parent: locks.bones[0], local }, "locked parent"],
        [{ type: "set_node_pose", node: locks.bones[0], local }, "locked pose"],
        [
          { type: "set_attachment_pivot", slot: owner.slot, attachment, pivot },
          "locked pivot",
        ],
      ]) {
        const refused = await tools.apply(command);
        assert.equal(refused.isError, true, `${label} was accepted`);
        assert.equal(refused.body.error.code, "invalid_argument", label);
        assert.equal(tools.revision, lockedRevision, `${label} advanced the revision`);
      }
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), before, "refusals left the document intact");
    });
  });

  test("a locked mirror joint refuses atomically", async () => {
    await withRig("organic", async (tools) => {
      const before = await tools.snapshot();
      const locked = await tools.apply({ type: "set_locked_bones", nodes: ["neck"] });
      assert.equal(locked.isError, false, JSON.stringify(locked.body));
      const revision = tools.revision;
      const refused = await tools.apply({
        type: "mirror_nodes",
        axis: "x",
        nodes: ["neck"],
      });
      assert.equal(refused.isError, true, "a locked mirror joint was moved");
      assert.equal(refused.body.error.code, "invalid_argument");
      assert.equal(tools.revision, revision, "the refusal advanced the revision");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), before, "the locked mirror kept history clean");
    });
  });

  test("attachment patch operations reach the shared creation and pivot store", async () => {
    const expected = fixture("pivot", "rigid", "palm.art", "0.2", "-0.15", "25");
    await withRig("rigid", async (tools) => {
      const applied = await tools.patch([
        {
          op: "update",
          kind: "attachment",
          id: "palm.art",
          fields: { pivot: expected.pivot },
        },
      ]);
      assert.equal(applied.isError, false, JSON.stringify(applied.body));
      assertPivotWorld(
        await tools.sample(),
        { id: "palm" },
        { id: "palm.art" },
        expected.attachment_world,
        "patch pivot",
      );
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), tools.document, "patch pivot undo");

      const created = await tools.patch([
        {
          op: "create",
          kind: "attachment",
          value: {
            slot: "palm",
            id: "patched.art",
            name: "Patched",
            asset: "part",
            region: [0, 0, 8, 8],
            pivot: expected.pivot,
            size: { x: 0.9, y: 0.7 },
          },
        },
      ]);
      assert.equal(created.isError, false, JSON.stringify(created.body));
      const revision = tools.revision;
      const unknown = await tools.patch([
        {
          op: "update",
          kind: "attachment",
          id: "ghost",
          fields: { pivot: expected.pivot },
        },
      ]);
      assert.equal(unknown.isError, true, "an unknown attachment update was accepted");
      assert.equal(unknown.body.error.code, "not_found");
      assert.equal(tools.revision, revision, "the refusal advanced the revision");
      await tools.undo();
      assert.deepEqual(await tools.snapshot(), tools.document, "patch create undo");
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
