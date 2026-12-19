// Focused standalone MCP checks for symmetric pairs and bounded symmetry
// inspection.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests drive the real WebAssembly store a client reaches over this surface:
// `animator_apply` commits the pairing commands, `animator_inspect
// { mode: "symmetry" }` lists explicit pairs with a bounded limit and resolves
// at most one target through explicit pairs plus a caller-supplied inferred
// candidate pool, with ties reported in deterministic `ObjectRef` order.
//
// Coverage:
//
//   1. set_symmetric_pair and remove_symmetric_pair commit canonical sorted
//      pairs, accept a reversed re-declaration without a second entry, and an
//      atomic batch rolls back when a later command fails;
//   2. an explicit pair list is bounded by limit with total_pairs and
//      truncated, and an explicit counterpart wins over supplied inferred
//      candidates;
//   3. suffix inference resolves one candidate; multiple tied candidates are
//      reported as ambiguous in deterministic order with a null counterpart;
//      nonexistent, duplicate and self candidates are filtered; no candidate
//      is unpaired;
//   4. unknown targets, oversized limits/candidates/suffixes, malformed shapes
//      and cross-mode fields are refused without changing the revision or
//      document, and reads never write.
//
// Run with: node --test animator/mcp/tests/standalone-symmetry.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const fixture = JSON.parse(
  await readFile(join(repoRoot, "animator/editor/demo/orbit.json"), "utf8"),
);

const node = (id) => ({ kind: "node", node: id });
const setPair = (left, right) => ({
  type: "set_symmetric_pair",
  left,
  right,
});
const removePair = (left, right) => ({
  type: "remove_symmetric_pair",
  left,
  right,
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const failureOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

describe("standalone symmetric pairs", () => {
  let tools;

  before(async () => {
    tools = composeTargets(await createStandalone());
  });

  after(async () => {
    await tools.close();
  });

  beforeEach(async () => {
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(fixture) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));
  const symmetry = async (args = {}) =>
    envelopeOf(await tools.call("animator_inspect", { mode: "symmetry", ...args }));
  const apply = async (base_revision, command) =>
    envelopeOf(await tools.call("animator_apply", { base_revision, command }));
  const applyBatch = async (base_revision, commands) =>
    envelopeOf(await tools.call("animator_apply", { base_revision, commands }));

  test("pairing commands commit canonical pairs, keep duplicates single and roll back atomically", async () => {
    assert.deepEqual(await apply(0, setPair(node("pelvis"), node("chest"))), {
      ok: true,
      revision: 1,
    });
    const stored = (await snapshot()).document.symmetric_pairs;
    assert.deepEqual(stored, [{ left: node("chest"), right: node("pelvis") }]);

    // Re-declaring the same pair in either order is accepted without adding a
    // second entry or changing the canonical ends.
    assert.deepEqual(await apply(1, setPair(node("chest"), node("pelvis"))), {
      ok: true,
      revision: 2,
    });
    assert.deepEqual((await snapshot()).document.symmetric_pairs, stored);

    const before = await snapshot();
    const failed = failureOf(
      await tools.call("animator_apply", {
        base_revision: 2,
        commands: [
          removePair(node("chest"), node("pelvis")),
          setPair(node("head"), node("head")),
        ],
      }),
    );
    assert.equal(failed.ok, false);
    assert.equal(failed.revision, 2);
    assert.equal(failed.error.code, "invalid_argument");
    assert.deepEqual(await snapshot(), before, "a failed batch leaves the pair intact");

    assert.deepEqual(await apply(2, removePair(node("pelvis"), node("chest"))), {
      ok: true,
      revision: 3,
    });
    const removed = await snapshot();
    assert.equal(Object.hasOwn(removed.document, "symmetric_pairs"), false);
    // Removing an absent pair still succeeds because the postcondition holds.
    assert.deepEqual(await apply(3, removePair(node("pelvis"), node("chest"))), {
      ok: true,
      revision: 4,
    });
  });

  test("a bounded explicit pair list reports truncation and explicit resolution wins", async () => {
    assert.deepEqual(
      await applyBatch(0, [
        setPair(node("pelvis"), node("chest")),
        setPair(node("root"), node("head")),
      ]),
      { ok: true, revision: 1 },
    );
    const before = await snapshot();

    const listed = await symmetry();
    assert.deepEqual(listed, {
      ok: true,
      revision: 1,
      pairs: [
        { left: node("chest"), right: node("pelvis") },
        { left: node("head"), right: node("root") },
      ],
      total_pairs: 2,
      truncated: false,
    });

    const page = await symmetry({ limit: 1 });
    assert.equal(page.ok, true);
    assert.equal(page.pairs.length, 1);
    assert.deepEqual(page.pairs[0], { left: node("chest"), right: node("pelvis") });
    assert.equal(page.total_pairs, 2);
    assert.equal(page.truncated, true);

    const explicit = await symmetry({
      target: node("chest"),
      candidates: [node("root"), node("head")],
    });
    assert.deepEqual(explicit.target, node("chest"));
    assert.deepEqual(explicit.resolution, {
      status: "explicit",
      source: "explicit",
      counterpart: node("pelvis"),
      candidates: [],
    });

    // Reads never move the revision or document.
    assert.deepEqual(await snapshot(), before);
  });

  test("inference resolves one survivor and reports deterministic ambiguity", async () => {
    const inferred = await symmetry({
      target: node("upper_arm.L"),
      suffixes: [{ from: ".L", to: ".R" }],
    });
    assert.equal(inferred.ok, true);
    assert.deepEqual(inferred.resolution, {
      status: "inferred",
      source: "inferred",
      counterpart: node("upper_arm.R"),
      candidates: [],
    });

    // One suffix survivor plus one duplicate, self, missing and unsorted
    // candidate ties, so the reply is ordered by ObjectRef and never guesses.
    const ambiguous = await symmetry({
      target: node("upper_arm.L"),
      suffixes: [{ from: ".L", to: ".R" }],
      candidates: [
        node("upper_arm.R"),
        node("forearm.R"),
        node("forearm.R"),
        node("missing"),
        node("upper_arm.L"),
      ],
    });
    assert.equal(ambiguous.ok, true);
    assert.deepEqual(ambiguous.resolution, {
      status: "ambiguous",
      source: null,
      counterpart: null,
      candidates: [node("forearm.R"), node("upper_arm.R")],
    });

    const unpaired = await symmetry({ target: node("forearm.L") });
    assert.deepEqual(unpaired.resolution, {
      status: "unpaired",
      source: null,
      counterpart: null,
      candidates: [],
    });
  });

  test("bounds, unknown targets and malformed fields fail without writing", async () => {
    const before = await snapshot();

    const unknown = failureOf(
      await tools.call("animator_inspect", {
        mode: "symmetry",
        target: node("missing"),
      }),
    );
    assert.equal(unknown.ok, false);
    assert.equal(unknown.revision, 0);
    assert.deepEqual(unknown.error, {
      code: "unknown_id",
      message: "unknown node missing",
    });

    for (const [args, code, pattern] of [
      [{ limit: 0 }, "invalid_argument", /limit must be between 1 and 256/],
      [{ limit: 257 }, "invalid_argument", /limit must be between 1 and 256/],
      [
        {
          target: node("upper_arm.L"),
          suffixes: Array.from({ length: 33 }, () => ({ from: ".L", to: ".R" })),
        },
        "invalid_argument",
        /suffixes is limited to 32 pairs/,
      ],
      [
        {
          target: node("upper_arm.L"),
          candidates: Array.from({ length: 257 }, () => node("upper_arm.R")),
        },
        "invalid_argument",
        /candidates is limited to 256 references/,
      ],
      [
        { target: node("upper_arm.L"), extra: true },
        "parse_error",
        /parse arguments: unknown field `extra`/,
      ],
      [
        { target: node("upper_arm.L"), suffixes: [{ from: ".L" }] },
        "parse_error",
        /parse arguments: missing field `to`/,
      ],
      [
        { target: { kind: "bone", node: "upper_arm.L" } },
        "parse_error",
        /parse arguments:/,
      ],
      [
        { target: node("upper_arm.L"), candidates: "forearm.R" },
        "parse_error",
        /expected a sequence/,
      ],
    ]) {
      const rejected = failureOf(
        await tools.call("animator_inspect", { mode: "symmetry", ...args }),
      );
      assert.equal(rejected.revision, 0, JSON.stringify(args));
      assert.equal(rejected.error.code, code, JSON.stringify(args));
      assert.match(rejected.error.message, pattern, JSON.stringify(args));
    }

    // Cross-mode fields stay closed and unsupported modes still fail.
    const limitsWithTarget = failureOf(
      await tools.call("animator_inspect", {
        mode: "limits",
        node: "chest",
        target: node("chest"),
      }),
    );
    assert.equal(limitsWithTarget.error.code, "parse_error");
    assert.match(limitsWithTarget.error.message, /unknown field `target`/);
    const summaryWithLimit = failureOf(
      await tools.call("animator_inspect", { mode: "summary", limit: 1 }),
    );
    assert.equal(summaryWithLimit.error.code, "parse_error");
    assert.match(summaryWithLimit.error.message, /unknown field `limit`/);
    const unknownMode = failureOf(
      await tools.call("animator_inspect", { mode: "nope" }),
    );
    assert.equal(unknownMode.error.code, "parse_error");
    assert.match(
      unknownMode.error.message,
      /expected `summary`, `snapshot`, `order`, `limits`, `symmetry`, `contact_points`, `rig`, `contact_windows` or `landmarks`/,
    );

    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await apply(0, setPair(node("chest"), node("pelvis"))), {
      ok: true,
      revision: 1,
    });
  });
});
