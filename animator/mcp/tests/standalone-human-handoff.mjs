// End-to-end project handoff between a person editing in the editor and a
// standalone agent working the same project folder, in both directions.
//
// The folder is the handoff. It starts as the committed `rig_v2` project a
// person hands over with confirmed landmarks and no generated bones; an agent
// opens `animator.ron`, rigs the skeleton from those landmarks and saves; the
// person then corrects a joint, locks it and saves the folder the way the
// Setup panel does; the agent reopens the same file, reanalyses the corrected
// joints, applies only what the correction demands and saves again. Nothing
// here needs a browser: every agent step is the real `node server.mjs` stdio
// process on the committed WebAssembly package, and the person's side is the
// document text an editor save writes, read back through the same tool and a
// fresh server process.
//
// Coverage:
//
//   1. an agent rig apply followed by a project save is the document a person
//      opens, and a preview before it wrote nothing to the document or the file;
//   2. the person's saved joint correction - pivot, length and lock - survives
//      the agent's reopen exactly, and the reopened document still validates;
//   3. reanalysis of that file authors the same poses, so the person's saved
//      correction is preserved byte for byte and every joint keeps its pivot;
//   4. the person's moved landmark anchor is honoured by a second reanalysis
//      while the locked parent stays put, so the bounded difference is exactly
//      that one joint's two-unit move and its link length;
//   5. a stale `base_revision` is refused for `animator_rig` and for
//      `animator_project` with `expected`/`actual`, and writes nothing;
//   6. one undo restores the reopened document exactly and redo returns to the
//      applied state, so an apply stays one atomic history step;
//   7. a save after the person's second edit is refused as `external_edit` and
//      leaves those bytes on disk, so a session never overwrites a human save;
//   8. reopening that edit and saving it is byte-identical to the reopened
//      export, so the agent adds no churn to what the person wrote.
//
// Run with: node --test animator/mcp/tests/standalone-human-handoff.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { openMcpServer, repoRoot } from "./stdio-client.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

const SYMMETRIC = read("./fixtures/rig-from-landmarks/symmetric-humanoid.json");
const BASE_DOCUMENT = read("../../crates/schema/tests/fixtures/rig_v2.json");

const PROJECT_FILE = "animator.ron";

/** Pretty JSON text, the shape an editor project save writes. */
const textOf = (document) => `${JSON.stringify(document, null, 2)}\n`;

/** Deep clone a document so a fixture is never mutated between checks. */
const clone = (document) => JSON.parse(JSON.stringify(document));

const nodeOf = (document, id) => document.skeleton.nodes.find((node) => node.id === id);

/** Rest world transform of every node, composed from the authored rest chain. */
function restWorlds(document) {
  const nodes = new Map(document.skeleton.nodes.map((node) => [node.id, node]));
  const worlds = new Map();
  const world = (id, seen = new Set()) => {
    if (worlds.has(id)) return worlds.get(id);
    const node = nodes.get(id);
    assert.ok(node, `${id} exists in the document`);
    assert.ok(!seen.has(id), `${id} is not its own parent`);
    seen.add(id);
    const local = node.rest;
    const parent = node.parent === null ? IDENTITY : world(node.parent, seen);
    const cos = Math.cos(local.rotation_rad);
    const sin = Math.sin(local.rotation_rad);
    const a = cos * local.scale.x;
    const b = sin * local.scale.x;
    const c = -sin * local.scale.y;
    const d = cos * local.scale.y;
    const { x, y } = local.translation;
    const composed = {
      a: parent.a * a + parent.b * c,
      b: parent.a * b + parent.b * d,
      c: parent.c * a + parent.d * c,
      d: parent.c * b + parent.d * d,
      e: parent.a * x + parent.b * y + parent.e,
      f: parent.c * x + parent.d * y + parent.f,
    };
    worlds.set(id, composed);
    return composed;
  };
  for (const id of nodes.keys()) world(id);
  return worlds;
}

const IDENTITY = Object.freeze({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });

const worldPivot = (document, id) => {
  const world = restWorlds(document).get(id);
  return { x: world.e, y: world.f };
};

/** Every node id as `id -> node JSON`, so one diff names changed joints. */
function nodeTexts(document) {
  return new Map(document.skeleton.nodes.map((node) => [node.id, JSON.stringify(node)]));
}

/** Node ids whose authored record differs between two documents. */
function changedNodes(before, after) {
  const left = nodeTexts(before);
  const right = nodeTexts(after);
  const changed = [];
  for (const [id, text] of left) {
    if (right.get(id) !== text) changed.push(id);
  }
  for (const id of right.keys()) if (!left.has(id)) changed.push(id);
  return changed.sort();
}

/** Largest rest-world pivot drift of any node against a reference document. */
function pivotDrift(before, after) {
  const reference = new Map(
    [...restWorlds(before)].map(([id, world]) => [id, { x: world.e, y: world.f }]),
  );
  const drift = new Map();
  for (const [id, world] of restWorlds(after)) {
    const was = reference.get(id) ?? { x: world.e, y: world.f };
    drift.set(id, Math.hypot(world.e - was.x, world.f - was.y));
  }
  return drift;
}

/** First differing path between two documents, for a readable failure. */
function firstDifference(left, right, path = "") {
  if (left === right) return null;
  if (typeof left !== typeof right) return path + `: ${JSON.stringify(left)} != ${JSON.stringify(right)}`;
  if (left === null || right === null || typeof left !== "object") {
    return `${path}: ${JSON.stringify(left)} != ${JSON.stringify(right)}`;
  }
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    const found = firstDifference(left[key], right[key], path === "" ? key : `${path}.${key}`);
    if (found !== null) return found;
  }
  return null;
}

/** The symmetric landmark anchors resolved against one document's rest pose. */
function anchorsFrom(document) {
  return SYMMETRIC.anchors.map((anchor) => {
    const pivot = worldPivot(document, anchor.id);
    return { id: anchor.id, x: pivot.x, y: pivot.y };
  });
}

const rigBody = (anchors) => ({
  anchors,
  links: SYMMETRIC.links,
  slots: SYMMETRIC.expected.slots,
  constraints: SYMMETRIC.expected.constraints,
});

describe("human and standalone agent project handoff", () => {
  let dir;
  let projectPath;
  let human;
  let agent;

  /** One server process bound to the shared project folder. */
  const connect = () =>
    openMcpServer({ env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: dir } });

  const projectFile = () => readFile(projectPath, "utf8");

  before(async () => {
    const runs = join(repoRoot, "runs");
    await mkdir(runs, { recursive: true });
    dir = join(runs, "human-handoff");
    await mkdir(dir, { recursive: true });
    projectPath = join(dir, PROJECT_FILE);
    await writeFile(projectPath, textOf(BASE_DOCUMENT));
    human = await connect();
    agent = await connect();
  });

  after(async () => {
    await human?.close();
    await agent?.close();
  });

  const revision = async (server) =>
    (await server.call("animator_inspect", { mode: "summary" })).revision;

  /** Call a tool that must refuse; returns the parsed error envelope. */
  const refuse = async (server, name, args) => {
    const reply = await server.callRaw(name, args);
    assert.equal(reply.isError, true, `${name} refused: ${JSON.stringify(args)}`);
    const text = (reply.content ?? []).map((part) => part.text ?? '').join('\n');
    const envelope = JSON.parse(text);
    assert.equal(envelope.ok, false);
    return envelope;
  };

  const exported = async (server) => {
    const reply = await server.call("animator_export", { format: "json" });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return { revision: reply.revision, text: reply.document, document: JSON.parse(reply.document) };
  };

  test("an agent rig save is the project a person opens", async () => {
    const opened = await agent.call("animator_project", { operation: "open", path: PROJECT_FILE });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.revision, 0);
    const baseText = await projectFile();

    // A preview answers the plan and writes neither the document nor the file.
    const preview = await agent.call("animator_rig", {
      operation: "preview",
      ...rigBody(SYMMETRIC.anchors),
    });
    assert.equal(preview.ok, true, JSON.stringify(preview.error));
    assert.equal(await revision(agent), 0);
    assert.equal(await projectFile(), baseText);
    assert.deepEqual(
      preview.plan.nodes.map((node) => node.id),
      SYMMETRIC.expected.create_order,
    );

    const applied = await agent.call("animator_rig", {
      operation: "apply",
      base_revision: 0,
      ...rigBody(SYMMETRIC.anchors),
    });
    assert.equal(applied.ok, true, JSON.stringify(applied.error));
    assert.equal(await revision(agent), 1);

    const saved = await agent.call("animator_project", { operation: "save", base_revision: 1 });
    assert.equal(saved.ok, true, JSON.stringify(saved.error));
    assert.equal(await projectFile(), (await exported(agent)).text);

    // The person's editor opens the file: a fresh session sees the same rig.
    const reopened = await human.call("animator_project", { operation: "open", path: PROJECT_FILE });
    assert.equal(reopened.ok, true, JSON.stringify(reopened.error));
    assert.equal(reopened.revision, 0);
    const document = (await exported(human)).document;
    for (const id of SYMMETRIC.expected.create_order) {
      assert.ok(nodeOf(document, id), `${id} is in the opened project`);
    }
  });

  test("a person's joint correction and lock survives the agent's reopen", async () => {
    // The editor writes the whole document on save: the person nudged the
    // forearm pivot outward, kept its length and locked the bone.
    const corrected = clone((await exported(human)).document);
    const forearm = nodeOf(corrected, "forearm_l");
    forearm.rest.translation = { x: 26, y: 0 };
    forearm.local.translation = { x: 26, y: 0 };
    forearm.length = 24;
    corrected.locked_bones = ["forearm_l"];
    const humanText = textOf(corrected);
    await writeFile(projectPath, humanText);

    // A bound session notices the edit and refuses to overwrite it later.
    const context = await human.call("animator_project", { operation: "context" });
    assert.equal(context.ok, true);
    assert.equal(context.changed_on_disk, true);

    // The agent picks the person's file up from disk.
    const reopened = await agent.call("animator_project", { operation: "open", path: PROJECT_FILE });
    assert.equal(reopened.ok, true, JSON.stringify(reopened.error));
    assert.equal(reopened.revision, 0);

    const document = (await exported(agent)).document;
    assert.deepEqual(document.locked_bones, ["forearm_l"]);
    const landed = nodeOf(document, "forearm_l");
    assert.deepEqual(landed.rest.translation, { x: 26, y: 0 });
    assert.deepEqual(landed.local.translation, { x: 26, y: 0 });
    assert.equal(landed.length, 24);
    assert.deepEqual(worldPivot(document, "forearm_l"), { x: 42, y: 32 });
  });

  test("reanalysis preserves every authored joint the person saved", async () => {
    const before = await exported(agent);
    const anchors = anchorsFrom(before.document);
    assert.deepEqual(
      anchors.find((anchor) => anchor.id === "forearm_l"),
      { id: "forearm_l", x: 42, y: 32 },
    );

    const preview = await agent.call("animator_rig", {
      operation: "preview",
      ...rigBody(anchors),
    });
    assert.equal(preview.ok, true, JSON.stringify(preview.error));
    const plan = new Map(preview.plan.nodes.map((node) => [node.id, node]));
    assert.equal(plan.get("forearm_l").action, "preserve");
    assert.deepEqual(plan.get("forearm_l").rest.translation, { x: 26, y: 0 });
    assert.ok(
      preview.plan.omissions.some(
        (omission) => omission.kind === "node" && omission.id === "forearm_l" && omission.reason === "locked",
      ),
      "the locked joint is reported as omitted",
    );
    // The landmark is re-derived from the joint the person saved, so the child
    // link agrees with the corrected parent instead of snapping it back.
    assert.deepEqual(plan.get("hand_l").pivot, { x: 54, y: 32 });
    assert.deepEqual(plan.get("hand_l").local.translation, { x: 12, y: 0 });
    assert.equal(plan.get("hand_l").length, 12);
    assert.equal(await revision(agent), 0, "a preview writes nothing");

    // Applying the reanalysis authors the same values, so no joint moves.
    const applied = await agent.call("animator_rig", {
      operation: "apply",
      base_revision: 0,
      ...rigBody(anchors),
    });
    assert.equal(applied.ok, true, JSON.stringify(applied.error));
    assert.equal(await revision(agent), 1);
    const after = await exported(agent);
    assert.deepEqual(after.document, before.document, "reanalysis authors the same project");
    assert.deepEqual(changedNodes(before.document, after.document), []);
    for (const [id, distance] of pivotDrift(before.document, after.document)) {
      assert.equal(distance, 0, `${id} keeps its pivot after reanalysis`);
    }
    assert.deepEqual(nodeOf(after.document, "forearm_l"), nodeOf(before.document, "forearm_l"));
    assert.deepEqual(after.document.locked_bones, ["forearm_l"]);
  });

  test("a stale revision is refused by the rig and the project save", async () => {
    const before = await exported(agent);
    const staleApply = await refuse(agent, "animator_rig", {
      operation: "apply",
      base_revision: 0,
      ...rigBody(anchorsFrom(before.document)),
    });
    assert.equal(staleApply.ok, false);
    assert.equal(staleApply.error.code, "stale_revision");
    assert.equal(staleApply.error.expected, 0);
    assert.equal(staleApply.error.actual, 1);
    assert.equal(await revision(agent), 1);

    const staleSave = await refuse(agent, "animator_project", { operation: "save", base_revision: 0 });
    assert.equal(staleSave.error.code, "revision_conflict");
    // Both tools report the same pair: expected is the revision the caller
    // requested and actual is the revision that is current now.
    assert.equal(staleSave.error.expected, 0);
    assert.equal(staleSave.error.actual, 1);
    const after = await exported(agent);
    assert.deepEqual(after.document, before.document, "a refusal writes nothing");
  });

  test("one undo restores the reopened document exactly", async () => {
    const before = await exported(agent);
    const undone = await agent.call("animator_undo", { base_revision: before.revision });
    assert.equal(undone.ok, true, JSON.stringify(undone.error));
    assert.equal(await revision(agent), undone.revision);
    const restored = await exported(agent);
    assert.deepEqual(restored.document, before.document, firstDifference(restored.document, before.document));
    assert.deepEqual(nodeOf(restored.document, "hand_l"), nodeOf(before.document, "hand_l"));

    const redone = await agent.call("animator_redo", { base_revision: undone.revision });
    assert.equal(redone.ok, true, JSON.stringify(redone.error));
    assert.deepEqual((await exported(agent)).document, before.document);
    assert.deepEqual((await exported(agent)).document.locked_bones, ["forearm_l"]);
  });

  test("a person's moved landmark reanalyses against the locked parent", async () => {
    const before = await exported(agent);
    const anchors = anchorsFrom(before.document);
    const moved = anchors.map((anchor) =>
      anchor.id === "hand_l" ? { ...anchor, x: 56 } : anchor,
    );

    const preview = await agent.call("animator_rig", {
      operation: "preview",
      ...rigBody(moved),
    });
    assert.equal(preview.ok, true, JSON.stringify(preview.error));
    const plan = new Map(preview.plan.nodes.map((node) => [node.id, node]));
    assert.equal(plan.get("forearm_l").action, "preserve");
    assert.deepEqual(plan.get("hand_l").pivot, { x: 56, y: 32 });
    assert.deepEqual(plan.get("hand_l").local.translation, { x: 14, y: 0 });
    assert.equal(plan.get("hand_l").length, 14);

    const base = await revision(agent);
    const applied = await agent.call("animator_rig", {
      operation: "apply",
      base_revision: base,
      ...rigBody(moved),
    });
    assert.equal(applied.ok, true, JSON.stringify(applied.error));
    assert.equal(await revision(agent), applied.revision);
    const after = await exported(agent);
    assert.deepEqual(changedNodes(before.document, after.document), ["hand_l"]);
    const drift = pivotDrift(before.document, after.document);
    assert.equal(drift.get("hand_l"), 2, "the corrected landmark moves one joint by two units");
    for (const [id, distance] of drift) {
      if (id !== "hand_l") assert.equal(distance, 0, `${id} stays put`);
    }
    assert.deepEqual(nodeOf(after.document, "forearm_l"), nodeOf(before.document, "forearm_l"));
    assert.deepEqual(after.document.locked_bones, ["forearm_l"]);

    // The agent saves what it just applied, and that is what the person reopens.
    const saved = await agent.call("animator_project", {
      operation: "save",
      base_revision: await revision(agent),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved.error));
    assert.equal(await projectFile(), after.text);
    assert.deepEqual((JSON.parse(await projectFile())).locked_bones, ["forearm_l"]);
  });

  test("a save after a person's edit is refused instead of overwriting it", async () => {
    // The person reopens the saved project, nudges the locked pivot again and
    // saves: the folder file is now theirs.
    const corrected = clone(JSON.parse(await projectFile()));
    const forearm = nodeOf(corrected, "forearm_l");
    forearm.rest.translation = { x: 27, y: 0 };
    forearm.local.translation = { x: 27, y: 0 };
    const humanText = textOf(corrected);
    await writeFile(projectPath, humanText);

    const refused = await refuse(agent, "animator_project", {
      operation: "save",
      base_revision: await revision(agent),
    });
    assert.equal(refused.error.code, "external_edit");
    assert.equal(await projectFile(), humanText, "the person's bytes stay on disk");

    const context = await agent.call("animator_project", { operation: "context" });
    assert.equal(context.changed_on_disk, true);

    // Reopening is the recoverable path: the agent reads the correction and can
    // save it back unchanged, so the round trip adds no churn.
    const reopened = await agent.call("animator_project", { operation: "open", path: PROJECT_FILE });
    assert.equal(reopened.ok, true, JSON.stringify(reopened.error));
    assert.equal(reopened.revision, 0);
    const reopenedText = (await exported(agent)).text;
    const saved = await agent.call("animator_project", { operation: "save", base_revision: 0 });
    assert.equal(saved.ok, true, JSON.stringify(saved.error));
    assert.equal(await projectFile(), reopenedText);
    assert.deepEqual((JSON.parse(await projectFile())).locked_bones, ["forearm_l"]);

    const second = await agent.call("animator_project", { operation: "save", base_revision: 0 });
    assert.equal(second.ok, true, JSON.stringify(second.error));
    assert.equal(await projectFile(), reopenedText, "a repeated save is byte-identical");
    assert.equal(second.sha256, saved.sha256);

    // A stale save revision is still refused after the reopen.
    const stale = await refuse(agent, "animator_project", { operation: "save", base_revision: 3 });
    assert.equal(stale.error.expected, 3);
    assert.equal(stale.error.actual, 0);
    assert.equal(stale.error.code, "revision_conflict");
    assert.equal(await projectFile(), reopenedText);
  });
});
