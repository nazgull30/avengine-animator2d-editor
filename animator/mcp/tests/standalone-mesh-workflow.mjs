// Real stdio checks for the standalone `animator_mesh` weight workflow.
//
// The document starts as the shipped rig fixture, is auto-rigged through
// `animator_rig`, and then gains one image part on the newly bound body slot.
// Every following step goes through `server.mjs` and the committed WebAssembly
// package, so the envelopes are exactly what an MCP client receives.
//
// Coverage:
//
//   1. a rigid bind on an image part writes nothing and keeps the sprite;
//   2. one contour call converts the part and spreads a bone chain over the
//      new vertices in one revision, and one undo restores the sprite;
//   3. a contour without a chain stays unweighted, i.e. rigid on the slot bone,
//      and a later rigid bind collapses it onto one bone;
//   4. a rigid bind on an existing mesh keeps locked non-target shares, gives
//      the target bone only the free budget, refuses a locked target without a
//      write and costs one revision and one undo;
//   5. persistent locks survive a painted correction, protect a conflicting
//      paint, and stay pinned through smooth-and-normalize;
//   6. a stale revision, a missing revision, an unknown field, a bad operation,
//      a missing alpha and a paint on an image are each refused with no write.
//
// Run with: node --test animator/mcp/tests/standalone-mesh-workflow.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";

import { openMcpServer } from "./stdio-client.mjs";

const REPO = new URL("../../../", import.meta.url);
const BASE = JSON.parse(
  readFileSync(new URL("animator/crates/schema/tests/fixtures/rig_v2.json", REPO), "utf8"),
);
const BASE_TEXT = JSON.stringify(BASE);
const SYMMETRIC = JSON.parse(
  readFileSync(new URL("./fixtures/rig-from-landmarks/symmetric-humanoid.json", import.meta.url), "utf8"),
);

const SLOT = "body_slot";
const PART = "probe.body";
const ASSET = "probe";

/// Four-by-four coverage with cut corners, the same fixed mask the in-process
/// authoring check uses. The surface is smaller, so the contour stays tiny.
const ALPHA = Object.freeze({
  width: 4,
  height: 4,
  threshold: 0.5,
  grid_step: 1,
  coverage: [0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 0],
});

const attachmentOf = (snapshot) =>
  snapshot.document.skins[0].slots
    .find((slot) => slot.slot === SLOT)
    .attachments.find((entry) => entry.id === PART);

const kindOf = (snapshot) => attachmentOf(snapshot).kind;

const weightsOf = (kind, bone) =>
  kind.bone_influences.find((influence) => influence.bone === bone).weights;

/// Every vertex must sum to one and no weight may leave `0..=1`.
function assertNormalized(kind) {
  const count = kind.vertices.length;
  for (const influence of kind.bone_influences) {
    assert.equal(influence.weights.length, count, `${influence.bone} weight count`);
    for (const [index, weight] of influence.weights.entries()) {
      assert.ok(Number.isFinite(weight), `${influence.bone} weight ${index}`);
      assert.ok(weight >= 0 && weight <= 1, `${influence.bone} weight ${index} in range`);
    }
  }
  for (let index = 0; index < count; index += 1) {
    const total = kind.bone_influences.reduce((sum, row) => sum + row.weights[index], 0);
    assert.ok(Math.abs(total - 1) <= 1e-9, `vertex ${index} sums to ${total}`);
  }
}

describe("standalone mesh weight workflow on auto-rig output", () => {
  let server;

  before(async () => {
    server = await openMcpServer();
  });

  after(async () => {
    await server.close();
  });

  beforeEach(async () => {
    const opened = await server.call("animator_open", { content: BASE_TEXT });
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  /// Auto-rig the base fixture through the real tool, then add one image part
  /// on the slot the plan binds to the torso. Returns the resulting revision.
  async function riggedPart() {
    const rigged = await server.call("animator_rig", {
      operation: "apply",
      base_revision: 0,
      anchors: SYMMETRIC.anchors,
      links: SYMMETRIC.links,
      slots: SYMMETRIC.expected.slots,
      constraints: SYMMETRIC.expected.constraints,
    });
    assert.equal(rigged.ok, true, JSON.stringify(rigged));
    const added = await server.call("animator_apply", {
      base_revision: rigged.revision,
      command: {
        type: "create_image_attachment",
        slot: SLOT,
        id: PART,
        name: "Probe body",
        asset: ASSET,
        region: [0, 0, 4, 4],
        size: { x: 4, y: 4 },
      },
    });
    assert.equal(added.ok, true, JSON.stringify(added));
    return added.revision;
  }

  async function snapshot() {
    const state = await server.call("animator_inspect", { mode: "snapshot" });
    assert.equal(state.ok, true);
    return state;
  }

  /// Call a workflow that is expected to be refused and return its envelope.
  async function refusal(args) {
    const reply = await server.callRaw("animator_mesh", args);
    assert.equal(reply.isError, true, "the workflow must be refused");
    return JSON.parse((reply.content ?? []).map((part) => part.text ?? "").join("\n"));
  }

  test("a rigid bind writes nothing and keeps the image sprite", async () => {
    const revision = await riggedPart();
    const rigid = await server.call("animator_mesh", {
      operation: "rigid",
      base_revision: revision,
      slot: SLOT,
      attachment: PART,
      bone: "torso",
    });
    assert.equal(rigid.ok, true, JSON.stringify(rigid));
    assert.equal(rigid.changed, false);
    assert.equal(rigid.kind, "image");
    assert.equal(rigid.vertex_count, 0);
    assert.equal(rigid.revision, revision);

    const after = await snapshot();
    assert.equal(after.revision, revision);
    assert.equal(kindOf(after).kind, "image");
  });

  test("one contour call converts and weights, and one undo restores the sprite", async () => {
    const revision = await riggedPart();
    const before = kindOf(await snapshot());

    const contour = await server.call("animator_mesh", {
      operation: "contour",
      base_revision: revision,
      slot: SLOT,
      attachment: PART,
      alpha: ALPHA,
      chain: ["torso", "chest"],
    });
    assert.equal(contour.ok, true, JSON.stringify(contour));
    assert.equal(contour.changed, true);
    assert.equal(contour.kind, "mesh");
    assert.equal(contour.revision, revision + 1);
    assert.ok(contour.vertex_count >= 3);
    assert.ok(contour.triangle_count >= 1);
    assert.deepEqual(contour.bones, ["torso", "chest"]);

    const converted = await snapshot();
    assert.equal(converted.revision, revision + 1);
    assertNormalized(kindOf(converted));

    const undone = await server.call("animator_undo", { base_revision: contour.revision });
    assert.equal(undone.ok, true);
    const restored = await snapshot();
    assert.deepEqual(kindOf(restored), before, "undo restores the original sprite exactly");
  });

  test("a contour without a chain stays rigid and a later bind collapses it onto one bone", async () => {
    const revision = await riggedPart();
    const contour = await server.call("animator_mesh", {
      operation: "contour",
      base_revision: revision,
      slot: SLOT,
      attachment: PART,
      alpha: ALPHA,
    });
    assert.equal(contour.ok, true, JSON.stringify(contour));
    assert.deepEqual(contour.bones, [], "an unweighted mesh follows its slot bone");

    const rigid = await server.call("animator_mesh", {
      operation: "rigid",
      base_revision: contour.revision,
      slot: SLOT,
      attachment: PART,
      bone: "torso",
    });
    assert.equal(rigid.ok, true, JSON.stringify(rigid));
    assert.equal(rigid.revision, contour.revision + 1);
    assert.deepEqual(rigid.bones, ["torso"]);

    const bound = kindOf(await snapshot());
    assert.deepEqual(weightsOf(bound, "torso"), bound.vertices.map(() => 1));
    assertNormalized(bound);

    const undone = await server.call("animator_undo", { base_revision: rigid.revision });
    assert.equal(undone.ok, true);
    assert.equal(kindOf(await snapshot()).bone_influences, undefined);
  });

  /// The rigid parity case against the editor panel: a locked non-target cell
  /// keeps its stored share, the unlocked target bone takes only the free
  /// budget, a fully allocated vertex gives it nothing, and a locked target
  /// cell that disagrees refuses the batch instead of rewriting the lock.
  test("a rigid bind keeps locked shares and refuses a locked target", async () => {
    const revision = await riggedPart();
    const contour = await server.call("animator_mesh", {
      operation: "contour",
      base_revision: revision,
      slot: SLOT,
      attachment: PART,
      alpha: ALPHA,
      chain: ["torso", "chest"],
    });
    assert.equal(contour.ok, true, JSON.stringify(contour));
    assert.ok(contour.vertex_count >= 3, "the case needs three vertices");

    // Vertex 0 is fully allocated to the other bone, vertex 1 keeps a locked
    // share and vertex 2 is free.
    const painted = await server.call("animator_mesh", {
      operation: "paint",
      base_revision: contour.revision,
      slot: SLOT,
      attachment: PART,
      vertices: [0, 1, 2],
      bone_influences: [
        { bone: "torso", weights: [0, 0.6, 0.3] },
        { bone: "chest", weights: [1, 0.4, 0.7] },
      ],
    });
    assert.equal(painted.ok, true, JSON.stringify(painted));
    const locks = await server.call("animator_mesh", {
      operation: "locks",
      base_revision: painted.revision,
      slot: SLOT,
      attachment: PART,
      locks: [{ bone: "chest", vertices: [0, 1] }],
    });
    assert.equal(locks.ok, true, JSON.stringify(locks));
    assert.equal(locks.locked_cells, 2);

    const before = kindOf(await snapshot());
    const rigid = await server.call("animator_mesh", {
      operation: "rigid",
      base_revision: locks.revision,
      slot: SLOT,
      attachment: PART,
      bone: "torso",
    });
    assert.equal(rigid.ok, true, JSON.stringify(rigid));
    assert.equal(rigid.changed, true);
    assert.equal(rigid.revision, locks.revision + 1, "one revision per bind");
    assert.deepEqual(rigid.bones, ["torso", "chest"]);
    assert.equal(rigid.locked_cells, 2);

    const bound = kindOf(await snapshot());
    assert.deepEqual(
      weightsOf(bound, "chest").slice(0, 2),
      weightsOf(before, "chest").slice(0, 2),
      "locked non-target shares keep their exact values",
    );
    assert.equal(weightsOf(bound, "torso")[0], 0, "a fully allocated vertex gives the target nothing");
    assert.ok(Math.abs(weightsOf(bound, "torso")[1] - 0.6) <= 1e-9, "the target takes the free budget");
    assert.equal(weightsOf(bound, "chest")[2], 0, "an unlocked non-target cell is cleared");
    assert.equal(weightsOf(bound, "torso")[2], 1, "an unlocked vertex binds fully");
    assertNormalized(bound);

    const undone = await server.call("animator_undo", { base_revision: rigid.revision });
    assert.equal(undone.ok, true);
    const restored = await snapshot();
    assert.deepEqual(kindOf(restored), before, "one undo restores the previous weights");

    // A locked target cell whose stored value is not the budget refuses the
    // whole bind: no revision, and the lock still holds its value.
    const conflicted = await server.call("animator_mesh", {
      operation: "locks",
      base_revision: restored.revision,
      slot: SLOT,
      attachment: PART,
      locks: [
        { bone: "chest", vertices: [0, 1] },
        { bone: "torso", vertices: [2] },
      ],
    });
    assert.equal(conflicted.ok, true, JSON.stringify(conflicted));
    const conflictedKind = kindOf(await snapshot());
    const refused = await refusal({
      operation: "rigid",
      base_revision: conflicted.revision,
      slot: SLOT,
      attachment: PART,
      bone: "torso",
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "invalid_argument");
    assert.equal(refused.revision, conflicted.revision);
    assert.deepEqual(
      kindOf(await snapshot()).bone_influences,
      conflictedKind.bone_influences,
      "the refused bind writes nothing",
    );

    // A locked target cell that already stores the budget is not an edit, so
    // the same bind still commits one revision and reaches the same weights.
    const agreed = await server.call("animator_mesh", {
      operation: "locks",
      base_revision: conflicted.revision,
      slot: SLOT,
      attachment: PART,
      locks: [
        { bone: "chest", vertices: [0, 1] },
        { bone: "torso", vertices: [0] },
      ],
    });
    assert.equal(agreed.ok, true, JSON.stringify(agreed));
    const boundAgain = await server.call("animator_mesh", {
      operation: "rigid",
      base_revision: agreed.revision,
      slot: SLOT,
      attachment: PART,
      bone: "torso",
    });
    assert.equal(boundAgain.ok, true, JSON.stringify(boundAgain));
    assert.equal(boundAgain.revision, agreed.revision + 1);
    assert.deepEqual(
      kindOf(await snapshot()).bone_influences,
      bound.bone_influences,
      "the bind reaches the same weights",
    );
  });

  test("locks protect a conflicting paint and stay pinned through corrections", async () => {
    const revision = await riggedPart();
    const contour = await server.call("animator_mesh", {
      operation: "contour",
      base_revision: revision,
      slot: SLOT,
      attachment: PART,
      alpha: ALPHA,
      chain: ["torso", "chest"],
    });
    assert.equal(contour.ok, true, JSON.stringify(contour));

    const locks = await server.call("animator_mesh", {
      operation: "locks",
      base_revision: contour.revision,
      slot: SLOT,
      attachment: PART,
      locks: [{ bone: "torso", vertices: [0, 1] }],
    });
    assert.equal(locks.ok, true, JSON.stringify(locks));
    assert.equal(locks.locked_cells, 2);
    const locked = weightsOf(kindOf(await snapshot()), "torso").slice(0, 2);

    const painted = await server.call("animator_mesh", {
      operation: "paint",
      base_revision: locks.revision,
      slot: SLOT,
      attachment: PART,
      vertices: [2],
      bone_influences: [
        { bone: "torso", weights: [0.25] },
        { bone: "chest", weights: [0.75] },
      ],
    });
    assert.equal(painted.ok, true, JSON.stringify(painted));
    const paintedKind = kindOf(await snapshot());
    assert.equal(weightsOf(paintedKind, "torso")[2], 0.25);
    assert.deepEqual(weightsOf(paintedKind, "torso").slice(0, 2), locked);

    const refused = await refusal({
      operation: "paint",
      base_revision: painted.revision,
      slot: SLOT,
      attachment: PART,
      vertices: [0],
      bone_influences: [
        { bone: "torso", weights: [0.5] },
        { bone: "chest", weights: [0.5] },
      ],
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "invalid_argument");
    assert.equal(refused.revision, painted.revision);
    assert.deepEqual(kindOf(await snapshot()), paintedKind, "the refused paint writes nothing");

    const corrected = await server.call("animator_mesh", {
      operation: "correct",
      base_revision: painted.revision,
      slot: SLOT,
      attachment: PART,
      mode: "smooth",
      iterations: 2,
      strength: 0.5,
    });
    assert.equal(corrected.ok, true, JSON.stringify(corrected));
    const correctedKind = kindOf(await snapshot());
    assertNormalized(correctedKind);
    assert.deepEqual(weightsOf(correctedKind, "torso").slice(0, 2), locked);
    assert.equal(corrected.locked_cells, 2);

    const normalized = await server.call("animator_mesh", {
      operation: "normalize",
      base_revision: corrected.revision,
      slot: SLOT,
      attachment: PART,
    });
    assert.equal(normalized.ok, true, JSON.stringify(normalized));
    assertNormalized(kindOf(await snapshot()));
  });

  test("stale revisions and malformed arguments are refused before any write", async () => {
    const revision = await riggedPart();

    const stale = await refusal({
      operation: "rigid",
      base_revision: revision - 1,
      slot: SLOT,
      attachment: PART,
      bone: "torso",
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "stale_revision");
    assert.equal(stale.error.expected, revision - 1);
    assert.equal(stale.error.actual, revision);

    const missing = await refusal({
      operation: "rigid",
      slot: SLOT,
      attachment: PART,
      bone: "torso",
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "parse_error");

    const unknown = await refusal({
      operation: "rigid",
      base_revision: revision,
      slot: SLOT,
      attachment: PART,
      bone: "torso",
      alpha: ALPHA,
    });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error.code, "parse_error");

    const badOperation = await refusal({
      operation: "sculpt",
      base_revision: revision,
      slot: SLOT,
      attachment: PART,
    });
    assert.equal(badOperation.ok, false);
    assert.equal(badOperation.error.code, "parse_error");

    const noAlpha = await refusal({
      operation: "contour",
      base_revision: revision,
      slot: SLOT,
      attachment: PART,
    });
    assert.equal(noAlpha.ok, false);
    assert.equal(noAlpha.error.code, "invalid_argument");

    const imagePaint = await refusal({
      operation: "paint",
      base_revision: revision,
      slot: SLOT,
      attachment: PART,
      vertices: [0],
      bone_influences: [{ bone: "torso", weights: [1] }],
    });
    assert.equal(imagePaint.ok, false);
    assert.equal(imagePaint.error.code, "invalid_argument");

    const shortMask = await refusal({
      operation: "contour",
      base_revision: revision,
      slot: SLOT,
      attachment: PART,
      alpha: { ...ALPHA, coverage: [1, 1] },
    });
    assert.equal(shortMask.ok, false);
    assert.equal(shortMask.error.code, "parse_error");

    const after = await snapshot();
    assert.equal(after.revision, revision);
    assert.equal(kindOf(after).kind, "image");
  });
});
