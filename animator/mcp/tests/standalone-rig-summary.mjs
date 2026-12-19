// Focused standalone MCP checks for the bounded rig summary inspection.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests drive the real WebAssembly store: `animator_inspect { mode: "rig" }`
// returns deterministic roles, explicit symmetric pairs, kinematic chains and
// unknown skeleton nodes from one validated document without mutation.
//
// Coverage:
//
//   1. unnamed branching chains follow parent links and sibling array order;
//   2. roles from a partial annotation set are sorted and a multi-role target
//      appears under every role instead of an ambiguous choice;
//   3. explicit pairs, tag-only and unannotated unknown nodes, and a bounded
//      limit with complete totals and one shared truncated flag;
//   4. closed request validation rejects cross-mode, malformed and oversized
//      fields without changing the revision or document.
//
// Run with: node --test animator/mcp/tests/standalone-rig-summary.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const fixture = JSON.parse(
  await readFile(join(repoRoot, "animator/editor/demo/orbit.json"), "utf8"),
);

const node = (id) => ({ kind: "node", node: id });
const hint = (id, role, side, rank, basis, confidence) => ({
  node: node(id),
  role,
  side,
  rank,
  basis,
  confidence,
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const failureOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

describe("standalone rig summary inspection", () => {
  let tools;

  before(async () => {
    tools = composeTargets(await createStandalone());
  });

  after(async () => {
    await tools.close();
  });

  const open = async (document) => {
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(document) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  };

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));
  const rig = async (args = {}) =>
    envelopeOf(await tools.call("animator_inspect", { mode: "rig", ...args }));

  const partial = (roles = true, pairs = true) => {
    const document = structuredClone(fixture);
    for (const entry of document.skeleton.nodes) entry.name = "";
    if (roles) {
      document.annotations = [
        { target: node("chest"), roles: ["socket", "root_motion"], tags: ["upper_body"] },
        { target: node("upper_arm.L"), roles: ["socket"] },
        { target: node("head"), tags: ["decorative"] },
        { target: { kind: "clip", clip: "wave" }, roles: ["loop"] },
      ];
    }
    if (pairs) {
      document.symmetric_pairs = [
        { left: node("upper_arm.L"), right: node("upper_arm.R") },
        { left: node("forearm.L"), right: node("forearm.R") },
      ];
    }
    return document;
  };

  before(async () => {
    await open(fixture);
  });

  test("returns deterministic roles, explicit pairs, unnamed branching chains and unknown nodes", async () => {
    await open(partial());
    const before = await snapshot();

    const summary = await rig();
    assert.deepEqual(summary, {
      ok: true,
      revision: 0,
      roles: [
        { role: "loop", target: { kind: "clip", clip: "wave" } },
        { role: "root_motion", target: node("chest") },
        { role: "socket", target: node("chest") },
        { role: "socket", target: node("upper_arm.L") },
      ],
      total_roles: 4,
      symmetric_pairs: [
        { left: node("upper_arm.L"), right: node("upper_arm.R") },
        { left: node("forearm.L"), right: node("forearm.R") },
      ],
      total_symmetric_pairs: 2,
      chains: [
        ["root", "pelvis", "chest", "head"],
        ["root", "pelvis", "chest", "upper_arm.L", "forearm.L"],
        ["root", "pelvis", "chest", "upper_arm.R", "forearm.R"],
        ["root", "pelvis", "thigh.L", "shin.L"],
        ["root", "pelvis", "thigh.R", "shin.R"],
      ],
      total_chains: 5,
      // No authored contact point, so no chain is load-bearing.
      secondary_chains: [
        ["root", "pelvis", "chest", "head"],
        ["root", "pelvis", "chest", "upper_arm.L", "forearm.L"],
        ["root", "pelvis", "chest", "upper_arm.R", "forearm.R"],
        ["root", "pelvis", "thigh.L", "shin.L"],
        ["root", "pelvis", "thigh.R", "shin.R"],
      ],
      total_secondary_chains: 5,
      contact_intervals: [],
      total_contact_intervals: 0,
      // An annotation always wins over a hint, so the two annotated nodes stay
      // absent here; a single-token id match is a 0.9 hint, a two-token id
      // match a 1.0 one.
      role_hints: [
        hint("root", "root", null, 0, "id", 0.9),
        hint("pelvis", "torso", null, 0, "id", 0.9),
        hint("head", "head", null, 0, "id", 0.9),
        hint("forearm.L", "forearm", "left", 0, "id", 0.9),
        hint("upper_arm.R", "upperarm", "right", 0, "id", 1),
        hint("forearm.R", "forearm", "right", 0, "id", 0.9),
        hint("thigh.L", "thigh", "left", 0, "id", 0.9),
        hint("shin.L", "shin", "left", 0, "id", 0.9),
        hint("thigh.R", "thigh", "right", 0, "id", 0.9),
        hint("shin.R", "shin", "right", 0, "id", 0.9),
      ],
      total_role_hints: 10,
      ambiguous_role_hints: [],
      total_ambiguous_role_hints: 0,
      unknown: [
        node("root"),
        node("pelvis"),
        node("head"),
        node("forearm.L"),
        node("upper_arm.R"),
        node("forearm.R"),
        node("thigh.L"),
        node("shin.L"),
        node("thigh.R"),
        node("shin.R"),
      ],
      total_unknown: 10,
      truncated: false,
    });

    // Reads repeat identically and never move the revision or document.
    assert.deepEqual(await rig(), summary);
    assert.deepEqual(await snapshot(), before);
  });

  test("handles partial rigs without annotations or pairs", async () => {
    await open(partial(false, false));
    const before = await snapshot();
    const summary = await rig();
    assert.deepEqual(summary.roles, []);
    assert.equal(summary.total_roles, 0);
    assert.deepEqual(summary.symmetric_pairs, []);
    assert.equal(summary.total_symmetric_pairs, 0);
    assert.equal(summary.chains.length, 5);
    assert.equal(summary.secondary_chains.length, 5);
    assert.equal(summary.total_secondary_chains, 5);
    assert.deepEqual(summary.contact_intervals, []);
    assert.equal(summary.total_contact_intervals, 0);
    assert.equal(summary.role_hints.length, 12);
    assert.equal(summary.total_role_hints, 12);
    assert.deepEqual(summary.ambiguous_role_hints, []);
    assert.equal(summary.unknown.length, 12);
    assert.equal(summary.total_unknown, 12);
    assert.equal(summary.truncated, false);
    assert.deepEqual(await snapshot(), before);
  });

  test("bounds each list with one limit and keeps complete totals", async () => {
    await open(partial());
    const before = await snapshot();

    const bounded = await rig({ limit: 2 });
    assert.equal(bounded.ok, true);
    assert.equal(bounded.roles.length, 2);
    assert.equal(bounded.total_roles, 4);
    assert.equal(bounded.symmetric_pairs.length, 2);
    assert.equal(bounded.total_symmetric_pairs, 2);
    assert.equal(bounded.chains.length, 2);
    assert.equal(bounded.total_chains, 5);
    assert.equal(bounded.unknown.length, 2);
    assert.equal(bounded.total_unknown, 10);
    assert.equal(bounded.role_hints.length, 2);
    assert.equal(bounded.total_role_hints, 10);
    assert.equal(bounded.secondary_chains.length, 2);
    assert.equal(bounded.total_secondary_chains, 5);
    assert.equal(bounded.total_contact_intervals, 0);
    assert.equal(bounded.total_ambiguous_role_hints, 0);
    assert.equal(bounded.truncated, true);
    assert.deepEqual(bounded.chains, [
      ["root", "pelvis", "chest", "head"],
      ["root", "pelvis", "chest", "upper_arm.L", "forearm.L"],
    ]);
    assert.deepEqual(await snapshot(), before);
  });

  test("defaults to sixty-four entries per list", async () => {
    const document = partial(false, false);
    document.annotations = document.skeleton.nodes.map((entry, index) => ({
      target: node(entry.id),
      roles: Array.from({ length: 8 }, (_, slot) => `role_${index}_${slot}`),
    }));
    await open(document);
    const summary = await rig();
    assert.equal(summary.total_roles, 12 * 8);
    assert.equal(summary.roles.length, 64);
    assert.equal(summary.total_role_hints, 0);
    assert.equal(summary.total_secondary_chains, 5);
    assert.equal(summary.truncated, true);
  });

  test("reports contact intervals, secondary chains and ambiguous hints", async () => {
    const document = partial(false, false);
    // One appended leaf whose name fits two different roles and whose id fits
    // none: the name decides and the pair stays reported, never chosen.
    const extra = structuredClone(document.skeleton.nodes[3]);
    extra.id = "sigil";
    extra.name = "Head Wing";
    extra.parent = "chest";
    document.skeleton.nodes.push(extra);
    document.contact_points = [
      { id: "heel", node: "shin.L", kind: "support", local: { x: 0, y: 0 } },
      { id: "palm", node: "forearm.L", kind: "contact", local: { x: 0, y: 0 } },
    ];
    await open(document);
    const before = await snapshot();

    const summary = await rig();
    assert.equal(summary.total_chains, 6);
    assert.equal(summary.truncated, false);
    assert.deepEqual(summary.contact_intervals, [
      {
        point: { kind: "point", point: "heel" },
        node: node("shin.L"),
        kind: "support",
        chain: ["root", "pelvis", "thigh.L", "shin.L"],
        depth: 3,
      },
      {
        point: { kind: "point", point: "palm" },
        node: node("forearm.L"),
        kind: "contact",
        chain: ["root", "pelvis", "chest", "upper_arm.L", "forearm.L"],
        depth: 4,
      },
    ]);
    assert.equal(summary.total_contact_intervals, 2);
    assert.deepEqual(summary.secondary_chains, [
      ["root", "pelvis", "chest", "head"],
      ["root", "pelvis", "chest", "upper_arm.R", "forearm.R"],
      ["root", "pelvis", "chest", "sigil"],
      ["root", "pelvis", "thigh.R", "shin.R"],
    ]);
    assert.equal(summary.total_secondary_chains, 4);
    assert.deepEqual(summary.ambiguous_role_hints, [
      { node: node("sigil"), candidates: ["head", "wing"], basis: "name" },
    ]);
    assert.equal(summary.total_ambiguous_role_hints, 1);
    assert.equal(summary.total_role_hints, 12);
    assert.ok(!summary.role_hints.some((entry) => entry.node.node === "sigil"));
    assert.deepEqual(await snapshot(), before);
  });

  test("closed validation rejects cross-mode, malformed and out-of-range requests", async () => {
    await open(partial());
    const before = await snapshot();
    for (const [args, code, pattern] of [
      [{ limit: 0 }, "invalid_argument", /limit must be between 1 and 256/],
      [{ limit: 257 }, "invalid_argument", /limit must be between 1 and 256/],
      [{ limit: "two" }, "parse_error", /parse arguments:/],
      [{ extra: true }, "parse_error", /parse arguments: unknown field `extra`/],
      [{ node: "root" }, "parse_error", /parse arguments: unknown field `node`/],
      [{ target: node("root") }, "parse_error", /parse arguments: unknown field `target`/],
      [{ suffixes: [{ from: ".L", to: ".R" }] }, "parse_error", /parse arguments: unknown field `suffixes`/],
      [{ candidates: [node("root")] }, "parse_error", /parse arguments: unknown field `candidates`/],
      [{ clip: "wave" }, "parse_error", /parse arguments: unknown field `clip`/],
    ]) {
      const rejected = failureOf(
        await tools.call("animator_inspect", { mode: "rig", ...args }),
      );
      assert.equal(rejected.ok, false, JSON.stringify(args));
      assert.equal(rejected.revision, 0, JSON.stringify(args));
      assert.equal(rejected.error.code, code, JSON.stringify(args));
      assert.match(rejected.error.message, pattern, JSON.stringify(args));
    }
    assert.deepEqual(await snapshot(), before);
  });
});
