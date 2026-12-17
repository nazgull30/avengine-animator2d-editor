// Documented round trip: rig inspection, isolated preview, commit and rollback.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests drive the real WebAssembly store with the exact requests the MCP guide
// shows for an editing session on the Orbit fixture: `animator_inspect
// { mode: "rig" }` reads the rig, `animator_apply { preview: true }` proposes a
// batch, the same payload commits it, and `animator_undo` restores the original
// document. A second sequence swaps one explicit symmetric pair through
// `animator_patch` and rolls that back too.
//
// Coverage:
//
//   1. the rig summary reports the fixture chains, unknown nodes and empty
//      roles and pairs, and leaves the document and revision unchanged;
//   2. a preview reports exactly the diff the commit then makes, keeps the
//      revision and the document text untouched, and a refused stale preview
//      writes nothing;
//   3. the commit is one revision and one undo step, and undo returns the
//      byte-identical original document;
//   4. the documented paired pose swap is one atomic patch, exchanges the two
//      authored locals, is its own inverse and is undone by one history step.
//
// The fixture is read-only: every test opens its own copy of the text and the
// file on disk is never written.
//
// Run with: node --test animator/mcp/tests/standalone-preview-rollback.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const fixtureText = await readFile(
  join(repoRoot, "animator/editor/demo/orbit.json"),
  "utf8",
);

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const failureOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

/** The documented batch: retime one head key and declare the arm pair. */
const documentedBatch = [
  {
    type: "set_keyframe",
    clip: "wave",
    node: "head",
    channel: "rotation",
    time_s: 0.5,
    value: 0.1,
    interpolation: { mode: "linear" },
  },
  {
    type: "set_symmetric_pair",
    left: { kind: "node", node: "upper_arm.L" },
    right: { kind: "node", node: "upper_arm.R" },
  },
];

const armPair = documentedBatch[1];

const armIds = ["upper_arm.L", "upper_arm.R"];

describe("documented inspect, preview, commit and rollback round trip", () => {
  let tools;

  beforeEach(async () => {
    if (tools) await tools.close();
    tools = composeTargets(await createStandalone());
    const opened = envelopeOf(
      await tools.call("animator_open", { content: fixtureText }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  after(async () => {
    if (tools) await tools.close();
  });

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));
  const inspect = async (args = {}) =>
    envelopeOf(await tools.call("animator_inspect", args));
  const readArms = async () =>
    envelopeOf(await tools.call("animator_select", { kinds: ["node"], ids: armIds }));
  const localsOf = (selected) =>
    new Map(selected.targets.map((target) => [target.id, target.local]));

  test("rig inspection reports chains and unknown nodes without writing", async () => {
    const before = await snapshot();
    const rig = await inspect({ mode: "rig" });
    assert.equal(rig.ok, true);
    assert.equal(rig.revision, 0);
    assert.deepEqual(rig.roles, []);
    assert.equal(rig.total_roles, 0);
    assert.deepEqual(rig.symmetric_pairs, []);
    assert.equal(rig.total_symmetric_pairs, 0);
    assert.deepEqual(rig.chains, [
      ["root", "pelvis", "chest", "head"],
      ["root", "pelvis", "chest", "upper_arm.L", "forearm.L"],
      ["root", "pelvis", "chest", "upper_arm.R", "forearm.R"],
      ["root", "pelvis", "thigh.L", "shin.L"],
      ["root", "pelvis", "thigh.R", "shin.R"],
    ]);
    assert.equal(rig.total_chains, 5);
    assert.equal(rig.total_unknown, 12);
    assert.equal(rig.truncated, false);

    const after = await snapshot();
    assert.equal(after.revision, 0);
    assert.deepEqual(after.document, before.document);
  });

  test("a preview reports the commit diff and writes nothing", async () => {
    const before = await snapshot();
    const preview = envelopeOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        commands: documentedBatch,
        preview: true,
      }),
    );
    assert.equal(preview.ok, true);
    assert.equal(preview.preview, true);
    assert.equal(preview.revision, 0);
    assert.equal(preview.next_revision, 1);
    assert.equal(preview.truncated, false);
    assert.equal(preview.change_count, 3);
    assert.deepEqual(
      preview.changes.map((change) => [change.path, change.change]),
      [
        [
          "/clips/wave/transform_tracks/head/rotation/0.5/interpolation/mode",
          "changed",
        ],
        ["/clips/wave/transform_tracks/head/rotation/0.5/value", "changed"],
        ["/symmetric_pairs", "added"],
      ],
    );

    // The preview left the document and the revision untouched.
    const after = await snapshot();
    assert.equal(after.revision, 0);
    assert.deepEqual(after.document, before.document);
    assert.equal((await inspect({})).revision, 0);

    // A stale proposal is refused exactly like the commit it stands in for.
    const stale = failureOf(
      await tools.call("animator_apply", {
        base_revision: 4,
        commands: documentedBatch,
        preview: true,
      }),
    );
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "stale_revision");
    assert.equal(stale.revision, 0);
    assert.deepEqual((await snapshot()).document, before.document);
  });

  test("the commit is one revision and one undo step", async () => {
    const before = await snapshot();
    const committed = envelopeOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        commands: documentedBatch,
      }),
    );
    assert.equal(committed.ok, true);
    assert.equal(committed.revision, 1);

    const applied = await snapshot();
    assert.equal(applied.revision, 1);
    const headTrack = applied.document.clips[0].transform_tracks.find(
      (track) => track.node === "head",
    );
    const headKey = headTrack.rotation.find((key) => key.time_s === 0.5);
    assert.equal(headKey.value, 0.1);
    assert.deepEqual(headKey.interpolation, { mode: "linear" });
    assert.deepEqual(applied.document.symmetric_pairs, [
      { left: armPair.left, right: armPair.right },
    ]);

    const undone = envelopeOf(
      await tools.call("animator_undo", { base_revision: 1 }),
    );
    assert.equal(undone.ok, true);
    assert.equal(undone.revision, 2);

    const restored = await snapshot();
    assert.equal(restored.revision, 2);
    assert.deepEqual(restored.document, before.document);
  });

  test("the documented paired pose swap is one patch and one undo", async () => {
    const committed = envelopeOf(
      await tools.call("animator_apply", { base_revision: 0, command: armPair }),
    );
    assert.equal(committed.ok, true);
    assert.equal(committed.revision, 1);

    const symmetry = await inspect({ mode: "symmetry" });
    assert.deepEqual(symmetry.pairs, [
      {
        left: { kind: "node", node: "upper_arm.L" },
        right: { kind: "node", node: "upper_arm.R" },
      },
    ]);

    const original = await readArms();
    const [left, right] = original.targets;
    assert.deepEqual(left.local, {
      translation: { x: -47, y: 60 },
      rotation_rad: -0.47123889803846897,
      scale: { x: 1, y: 1 },
    });
    assert.deepEqual(right.local, {
      translation: { x: 47, y: 60 },
      rotation_rad: 0.8552113334772214,
      scale: { x: 1, y: 1 },
    });

    const swap = (baseRevision, swappedLocal) => ({
      base_revision: baseRevision,
      operations: [
        {
          op: "update",
          kind: "node",
          id: "upper_arm.L",
          fields: { local: swappedLocal.get("upper_arm.R") },
        },
        {
          op: "update",
          kind: "node",
          id: "upper_arm.R",
          fields: { local: swappedLocal.get("upper_arm.L") },
        },
      ],
    });

    const swapped = envelopeOf(
      await tools.call(
        "animator_patch",
        swap(original.revision, localsOf(original)),
      ),
    );
    assert.equal(swapped.ok, true);
    assert.equal(swapped.revision, 2);

    const exchanged = await readArms();
    const afterSwap = localsOf(exchanged);
    assert.deepEqual(afterSwap.get("upper_arm.L"), right.local);
    assert.deepEqual(afterSwap.get("upper_arm.R"), left.local);

    const undone = envelopeOf(
      await tools.call("animator_undo", { base_revision: swapped.revision }),
    );
    assert.equal(undone.ok, true);
    assert.equal(undone.revision, 3);
    const restored = localsOf(await readArms());
    assert.deepEqual(restored.get("upper_arm.L"), left.local);
    assert.deepEqual(restored.get("upper_arm.R"), right.local);
  });

  test("the swap is its own inverse, so a second patch restores the pose", async () => {
    envelopeOf(
      await tools.call("animator_apply", { base_revision: 0, command: armPair }),
    );
    const original = await readArms();
    const swap = (baseRevision, swappedLocal) => ({
      base_revision: baseRevision,
      operations: [
        {
          op: "update",
          kind: "node",
          id: "upper_arm.L",
          fields: { local: swappedLocal.get("upper_arm.R") },
        },
        {
          op: "update",
          kind: "node",
          id: "upper_arm.R",
          fields: { local: swappedLocal.get("upper_arm.L") },
        },
      ],
    });

    const first = envelopeOf(
      await tools.call(
        "animator_patch",
        swap(original.revision, localsOf(original)),
      ),
    );
    assert.equal(first.revision, 2);

    // The second swap reads the exchanged locals and exchanges them again.
    const second = envelopeOf(
      await tools.call(
        "animator_patch",
        swap(first.revision, localsOf(await readArms())),
      ),
    );
    assert.equal(second.revision, 3);

    const restored = await readArms();
    assert.equal(restored.revision, 3);
    assert.deepEqual(restored.targets, original.targets);
  });
});
