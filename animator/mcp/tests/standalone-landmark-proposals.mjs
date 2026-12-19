// Focused standalone MCP checks for bounded landmark proposals and manual
// assignments.
//
// The check drives the real `node server.mjs` stdio process on the committed
// `crates/wasm/pkg` module, so every reply is the envelope an MCP client
// receives from the shipped surface: `animator_inspect { mode: "landmarks" }`
// reads the deterministic layer-to-landmark proposals, and `animator_patch`
// writes a manual assignment as one ordinary slot annotation.
//
// Coverage:
//
//   1. Orbit proposes one landmark per slot in document order, from the authored
//      names, with fixed confidences and no candidates;
//   2. every list is bounded by `limit` while totals stay complete, and a
//      proposal read is deterministic and never changes the document, revision
//      or history;
//   3. a manual assignment through `set_annotation` wins as `manual` evidence,
//      survives a reopen through `animator_open`, and undo removes it as one
//      revision;
//   4. a locked attachment or locked bone refuses a persisted assignment and a
//      request hint with reason `locked` instead of applying it;
//   5. ambiguous ties and missing layers are reported with stable ids and
//      reasons instead of a guess, while a request hint settles the layer;
//   6. malformed requests, cross-mode fields and oversized or duplicate hints
//      are refused without changing the revision.
//
// Run with: node --test animator/mcp/tests/standalone-landmark-proposals.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { openMcpServer, repoRoot } from "./stdio-client.mjs";

const ORBIT_RON = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");
const ORBIT_JSON = JSON.parse(
  await readFile(join(repoRoot, "animator/editor/demo/orbit.json"), "utf8"),
);

const HINT_LIMIT = 256;

const slotTarget = (slot) => ({ kind: "slot", id: slot });
const assignment = (layer, landmark) => ({ layer, landmark });

describe("standalone landmark proposals", () => {
  let server;

  before(async () => {
    server = await openMcpServer();
  });

  after(async () => {
    await server?.close();
  });

  /** Open Orbit at revision 0, the state every check starts from. */
  async function openOrbit() {
    const opened = await server.call("animator_open", { content: ORBIT_RON });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.revision, 0);
  }

  async function snapshot() {
    return server.call("animator_inspect", { mode: "snapshot" });
  }

  async function revision() {
    return (await server.call("animator_inspect", {})).revision;
  }

  async function proposals(args = {}) {
    const reply = await server.call("animator_inspect", {
      mode: "landmarks",
      limit: 256,
      ...args,
    });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply;
  }

  /** Call one tool and return the refusal envelope it rendered. */
  async function refusal(name, args) {
    const reply = await server.callRaw(name, args);
    assert.equal(reply.isError, true, reply.content?.[0]?.text);
    return JSON.parse(reply.content[0].text);
  }

  test("proposes one landmark per slot in document order", async () => {
    await openOrbit();
    const document = (await snapshot()).document;
    const body = await proposals();
    assert.equal(body.revision, 0);
    assert.equal(body.total_proposals, document.slots.length);
    assert.deepEqual(
      body.proposals.map((proposal) => proposal.layer),
      document.slots.map((slot) => slot.id),
    );
    for (const proposal of body.proposals) {
      assert.equal(proposal.layer, proposal.slot);
      assert.equal(proposal.basis, "name", proposal.layer);
      assert.equal(proposal.confidence, 0.9, proposal.layer);
      assert.equal(proposal.hint_source, null, proposal.layer);
      assert.deepEqual(proposal.candidates, [], proposal.layer);
      assert.equal(proposal.landmark, document.slots.find((slot) => slot.id === proposal.layer).bone);
    }
    assert.deepEqual(body.ambiguous, []);
    assert.deepEqual(body.missing, []);
    assert.deepEqual(body.rejected_hints, []);
    assert.equal(body.truncated, false);
  });

  test("bounds each list while keeping totals, and reads are deterministic", async () => {
    await openOrbit();
    const first = await proposals({ limit: 3 });
    assert.equal(first.proposals.length, 3);
    assert.equal(first.total_proposals, 11);
    assert.equal(first.truncated, true);
    assert.deepEqual(await proposals({ limit: 3 }), first);
    assert.equal(await revision(), 0);
  });

  test("a read never changes the document, revision or history", async () => {
    await openOrbit();
    const before = await snapshot();
    await proposals({ max_distance: 0.5, hints: [assignment("slot.head", "joint_2")] });
    await proposals();
    const after = await snapshot();
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.document, before.document);

    // The read pushes no history: undo still reverts the single patch below.
    const patched = await server.call("animator_patch", {
      base_revision: 0,
      operations: [
        {
          op: "set_annotation",
          target: slotTarget("slot.head"),
          roles: ["landmark:joint_2"],
        },
      ],
    });
    assert.equal(patched.ok, true, JSON.stringify(patched.error));
    assert.equal(patched.revision, 1);
    await proposals();
    assert.equal(await revision(), 1);
    const undone = await server.call("animator_undo", { base_revision: 1 });
    assert.equal(undone.ok, true, JSON.stringify(undone.error));
    assert.equal(undone.revision, 2);
    const restored = await snapshot();
    assert.deepEqual(restored.document, before.document);
  });

  test("a manual assignment wins, survives a reopen and undoes as one revision", async () => {
    await openOrbit();
    const patched = await server.call("animator_patch", {
      base_revision: 0,
      operations: [
        {
          op: "set_annotation",
          target: slotTarget("slot.head"),
          roles: ["landmark:joint_2"],
        },
      ],
    });
    assert.equal(patched.ok, true, JSON.stringify(patched.error));

    const manual = (await proposals()).proposals.find((proposal) => proposal.layer === "slot.head");
    assert.equal(manual.landmark, "joint_2");
    assert.equal(manual.basis, "manual");
    assert.equal(manual.confidence, 1);
    assert.equal(manual.hint_source, "annotation");

    // A request hint for the same layer wins over the persisted annotation.
    const overridden = await proposals({ hints: [assignment("slot.head", "joint_1")] });
    const requestHint = overridden.proposals.find((proposal) => proposal.layer === "slot.head");
    assert.equal(requestHint.landmark, "joint_1");
    assert.equal(requestHint.basis, "manual");
    assert.equal(requestHint.hint_source, "request");

    // The annotation is document data, so a reopen keeps the assignment.
    const reopenedDocument = (await snapshot()).document;
    const reopened = await server.call("animator_open", {
      content: JSON.stringify(reopenedDocument),
    });
    assert.equal(reopened.ok, true, JSON.stringify(reopened.error));
    assert.equal(reopened.revision, 0);
    const persisted = (await proposals()).proposals.find(
      (proposal) => proposal.layer === "slot.head",
    );
    assert.equal(persisted.landmark, "joint_2");
    assert.equal(persisted.basis, "manual");
    assert.equal(persisted.hint_source, "annotation");
  });

  test("a locked attachment or bone refuses the assignment", async () => {
    await openOrbit();
    const patched = await server.call("animator_patch", {
      base_revision: 0,
      operations: [
        {
          op: "set_annotation",
          target: slotTarget("slot.head"),
          roles: ["landmark:joint_2"],
        },
      ],
    });
    assert.equal(patched.ok, true, JSON.stringify(patched.error));
    const locked = await server.call("animator_apply", {
      base_revision: patched.revision,
      command: { type: "set_locked_attachments", attachments: ["orbit.head"] },
    });
    assert.equal(locked.ok, true, JSON.stringify(locked.error));

    const body = await proposals();
    assert.equal(body.revision, locked.revision);
    assert.deepEqual(body.rejected_hints, [
      { layer: "slot.head", landmark: "joint_2", reason: "locked" },
    ]);
    const head = body.proposals.find((proposal) => proposal.layer === "slot.head");
    assert.equal(head.basis, "name");
    assert.equal(head.landmark, "head");
    assert.equal(head.layer_locked, true);

    // A request hint cannot replace the persisted assignment either; the
    // refused request hint claims the layer, so the annotation is not re-read.
    const hinted = await proposals({ hints: [assignment("slot.head", "joint_1")] });
    assert.deepEqual(hinted.rejected_hints, [
      { layer: "slot.head", landmark: "joint_1", reason: "locked" },
    ]);

    // Undo removes the lock and the annotation returns as manual evidence.
    const undone = await server.call("animator_undo", { base_revision: locked.revision });
    assert.equal(undone.ok, true, JSON.stringify(undone.error));
    const relaxed = await proposals();
    assert.deepEqual(relaxed.rejected_hints, []);
    const manual = relaxed.proposals.find((proposal) => proposal.layer === "slot.head");
    assert.equal(manual.basis, "manual");
    assert.equal(manual.landmark, "joint_2");
    assert.equal(manual.layer_locked, false);
  });

  test("a locked bone refuses a hint naming it", async () => {
    await openOrbit();
    const locked = await server.call("animator_apply", {
      base_revision: 0,
      command: { type: "set_locked_bones", nodes: ["joint_2"] },
    });
    assert.equal(locked.ok, true, JSON.stringify(locked.error));
    const body = await proposals({ hints: [assignment("slot.chest", "joint_2")] });
    assert.deepEqual(body.rejected_hints, [
      { layer: "slot.chest", landmark: "joint_2", reason: "locked" },
    ]);
    assert.equal(body.revision, locked.revision);
  });

  test("ties and missing layers are reported with stable ids", async () => {
    const ambiguousDocument = structuredClone(ORBIT_JSON);
    // "Arm" names a side-free limb role two landmarks share, and "Mystery"
    // names nothing the shared vocabulary knows.
    ambiguousDocument.slots[0].name = "Arm";
    ambiguousDocument.slots[1].name = "Mystery";
    const opened = await server.call("animator_open", {
      content: JSON.stringify(ambiguousDocument),
    });
    assert.equal(opened.ok, true, JSON.stringify(opened.error));

    const body = await proposals();
    assert.deepEqual(body.ambiguous, [
      {
        layer: "slot.thigh.L",
        slot: "slot.thigh.L",
        candidates: ["upper_arm.L", "upper_arm.R"],
      },
    ]);
    const tied = body.proposals.find((proposal) => proposal.layer === "slot.thigh.L");
    assert.equal(tied.landmark, null);
    assert.equal(tied.basis, null);
    assert.equal(tied.confidence, 0);
    assert.deepEqual(tied.candidates, ["upper_arm.L", "upper_arm.R"]);
    assert.deepEqual(body.missing, [
      {
        layer: "slot.thigh.R",
        slot: "slot.thigh.R",
        reason: "geometry-disabled",
        layer_locked: false,
      },
    ]);

    // Without a placement the layer is missing for a stronger reason.
    const unplaced = structuredClone(ambiguousDocument);
    unplaced.slots[1].default_attachment = null;
    const unplacedOpen = await server.call("animator_open", { content: JSON.stringify(unplaced) });
    assert.equal(unplacedOpen.ok, true, JSON.stringify(unplacedOpen.error));
    const withoutPlacement = await proposals();
    assert.deepEqual(withoutPlacement.missing, [
      {
        layer: "slot.thigh.R",
        slot: "slot.thigh.R",
        reason: "no-placement",
        layer_locked: false,
      },
    ]);

    // A request hint settles only the layer it names; the tie stays a tie.
    const hinted = await proposals({ hints: [assignment("slot.thigh.L", "head")] });
    const settled = hinted.proposals.find((proposal) => proposal.layer === "slot.thigh.L");
    assert.equal(settled.basis, "manual");
    assert.equal(settled.landmark, "head");
    assert.deepEqual(hinted.ambiguous, []);
  });

  test("malformed requests and refused hints write nothing", async () => {
    await openOrbit();
    const bodies = [
      await refusal("animator_inspect", { mode: "landmarks", clip: "wave" }),
      await refusal("animator_inspect", { mode: "landmarks", hints: "slot.head" }),
      await refusal("animator_inspect", {
        mode: "landmarks",
        hints: [{ layer: "slot.head", landmark: "head", note: "x" }],
      }),
      await refusal("animator_inspect", {
        mode: "landmarks",
        hints: Array.from({ length: HINT_LIMIT + 1 }, () => assignment("slot.head", "head")),
      }),
      await refusal("animator_inspect", { mode: "landmarks", max_distance: -1 }),
      await refusal("animator_inspect", { mode: "landmarks", limit: 0 }),
      await refusal("animator_inspect", { mode: "landmarks", limit: 257 }),
    ];
    assert.match(bodies[0].error.message, /unknown field `clip`/);
    assert.match(bodies[1].error.message, /expected a sequence/);
    assert.match(bodies[2].error.message, /unknown field `note`/);
    assert.match(bodies[3].error.message, new RegExp(`at most ${HINT_LIMIT}`));
    assert.equal(bodies[4].error.code, "invalid_argument");
    assert.match(bodies[4].error.message, /max_distance/);
    assert.equal(bodies[5].error.code, "invalid_argument");
    assert.equal(bodies[6].error.code, "invalid_argument");
    for (const body of bodies) assert.equal(body.ok, false);
    assert.equal(await revision(), 0);

    // Unknown and duplicate hints are reported instead of applied.
    const body = await proposals({
      hints: [
        assignment("slot.head", "joint_1"),
        assignment("slot.head", "head"),
        assignment("slot.missing", "head"),
        assignment("slot.chest", "joint_missing"),
      ],
    });
    assert.deepEqual(body.rejected_hints, [
      { layer: "slot.head", landmark: "head", reason: "duplicate-layer" },
      { layer: "slot.missing", landmark: "head", reason: "unknown-layer" },
      { layer: "slot.chest", landmark: "joint_missing", reason: "unknown-landmark" },
    ]);
    const head = body.proposals.find((proposal) => proposal.layer === "slot.head");
    assert.equal(head.landmark, "joint_1");
    assert.equal(head.hint_source, "request");
    assert.equal(body.revision, 0);
  });
});
