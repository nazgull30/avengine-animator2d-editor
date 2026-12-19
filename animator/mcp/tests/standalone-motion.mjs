// Parametric motion through the advertised MCP surface.
//
//   node --test animator/mcp/tests/standalone-motion.mjs
//
// The client below is the whole harness: it spawns `node animator/mcp/server.mjs`
// and speaks newline-delimited JSON-RPC itself. Nothing here imports the motion
// layer, a stdio helper, Playwright or the bridge, so every assertion is the
// answer a fresh MCP client receives from `tools/list` and `tools/call` alone.
// The layer is imported once, at the end, only to drive `applyMotion` itself
// against the same live server.
//
// Covered: bounded discovery, a preview that writes nothing, one-revision
// atomic apply with one undo, stale revisions, an existing clip id, bone and
// track locks, a rig that misses roles, the two-stage `applyMotion` path and
// measured reference poses on the humanoid rig.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(TESTS_DIR, "../../..");
const SERVER = join(REPO, "animator/mcp/server.mjs");
const HUMAN = await readFile(join(REPO, "reference/humanoid/animator.ron"), "utf8");
const CHAIN = await readFile(join(REPO, "reference/chain/animator.ron"), "utf8");

let child;
let nextId = 1;
let buffer = "";
const pending = new Map();

/** Resolve one pending request when its reply line arrives. */
function onLine(line) {
  if (line.length === 0) return;
  const message = JSON.parse(line);
  const entry = pending.get(message.id);
  if (!entry) return;
  pending.delete(message.id);
  if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
  else entry.resolve(message.result);
}

before(async () => {
  child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let cut = buffer.indexOf("\n");
    while (cut >= 0) {
      const line = buffer.slice(0, cut).trim();
      buffer = buffer.slice(cut + 1);
      onLine(line);
      cut = buffer.indexOf("\n");
    }
  });
  child.stderr.resume();
  child.on("exit", (code) => {
    for (const entry of pending.values()) entry.reject(new Error(`server exited ${code}`));
    pending.clear();
  });
  send({
    jsonrpc: "2.0",
    id: nextId++,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fresh", version: "1" } },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
});

after(async () => {
  child?.stdin.end();
  await new Promise((resolveExit) => {
    if (child === undefined || child.exitCode !== null) resolveExit();
    else child.on("exit", resolveExit);
  });
});

/** Send one request and resolve with its `result`. */
function send(message) {
  return new Promise((resolveResult, reject) => {
    pending.set(message.id, { resolve: resolveResult, reject });
    child.stdin.write(`${JSON.stringify(message)}\n`);
  });
}

/** One `tools/call`, returning the MCP result and its parsed text envelope. */
async function callRaw(name, args = {}) {
  const result = await send({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } });
  const text = (result.content ?? []).map((part) => part.text ?? "").join("\n");
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    envelope = text;
  }
  return { isError: result.isError === true, envelope };
}

/** The text envelope of one call; a tool failure throws, like a real agent. */
async function call(name, args = {}) {
  const { isError, envelope } = await callRaw(name, args);
  if (isError) throw new Error(`${name}: ${JSON.stringify(envelope)}`);
  return envelope;
}

/** The refusal envelope of one call that must fail. */
async function failure(name, args) {
  const { isError, envelope } = await callRaw(name, args);
  assert.equal(isError, true, `${name} should have been refused`);
  return envelope;
}

const revision = async () => (await call("animator_inspect", {})).revision;
const documentText = async () => (await call("animator_export", { format: "json" })).document;
const reopen = async (text = HUMAN) => {
  const opened = await call("animator_open", { content: text });
  assert.equal(opened.revision, 0);
};

describe("discovery and preview", () => {
  test("tools/list advertises the motion tool next to the legacy names", async () => {
    const listed = await send({ jsonrpc: "2.0", id: nextId++, method: "tools/list" });
    const names = listed.tools.map((tool) => tool.name);
    assert.ok(names.includes("animator_motion"), names.join(","));
    assert.ok(names.includes("animator_generate"), "the procedural generators stay advertised");
    assert.ok(!names.includes("animator_preview"), "standalone never advertises a browser preview");
    const motion = listed.tools.find((tool) => tool.name === "animator_motion");
    assert.deepEqual(motion.inputSchema.required, ["operation"]);
    assert.deepEqual(motion.inputSchema.properties.operation.enum, ["catalogue", "preview", "apply"]);
    assert.deepEqual(motion.inputSchema.properties.controls.properties.style.enum, ["soft", "snappy", "heavy"]);
  });

  test("catalogue is bounded discovery with the rig it measured", async () => {
    await reopen();
    const catalogue = await call("animator_motion", { operation: "catalogue" });
    assert.equal(catalogue.format, 1);
    assert.deepEqual(catalogue.kinds, ["jump", "action", "gesture"]);
    assert.deepEqual(catalogue.styles, ["soft", "snappy", "heavy"]);
    assert.deepEqual(
      catalogue.templates.map((template) => template.id),
      [
        "jump_in_place",
        "jump_forward",
        "action_chop",
        "action_push",
        "gesture_wave",
        "gesture_nod",
        "gesture_shrug",
        "gesture_point",
      ],
    );
    assert.equal(catalogue.presets.length, 26);
    assert.ok(catalogue.templates.every((template) => template.supported === true));
    assert.equal(catalogue.rig.roles.pelvis, "pelvis");
    assert.deepEqual(catalogue.rig.proportions, { leg: 50, arm: 40, body_height: 94, pelvis_rest_y: 52 });
    assert.deepEqual(catalogue.rig.missing, []);
    assert.equal(catalogue.revision, 0, "discovery is read-only");
  });

  test("preview reports the real key times and writes nothing", async () => {
    await reopen();
    const before = await documentText();
    const chop = await call("animator_motion", { operation: "preview", template: "action_chop" });
    // The chop impact is the `strike` phase; `strike_deep` is its follow-through.
    assert.deepEqual(chop.key_times, [0, 0.24035, 0.3401, 0.4598, 0.55955, 0.7201, 0.95]);
    const times = Object.fromEntries(chop.phases.map((phase) => [phase.preset, phase.time_s]));
    assert.equal(times.strike, 0.4598);
    assert.equal(times.strike_deep, 0.55955);
    assert.equal(chop.key_count, 91);
    assert.equal(chop.track_count, 13);
    assert.equal(chop.revision, 0);
    assert.equal(await documentText(), before, "preview is not a write");

    // Both jump landings, measured on the clipping the template declares.
    const inPlace = await call("animator_motion", { operation: "preview", template: "jump_in_place" });
    const forward = await call("animator_motion", { operation: "preview", template: "jump_forward" });
    const landing = (preview) =>
      Object.fromEntries(preview.phases.map((phase) => [phase.preset, phase.time_s]));
    assert.equal(landing(inPlace).touchdown, 0.9801);
    assert.equal(landing(inPlace).absorb, 1.05975);
    assert.equal(landing(forward).touchdown, 1.1205);
    assert.equal(landing(forward).absorb, 1.2195);
    assert.ok(landing(forward).apex < landing(forward).touchdown);
    assert.equal(await revision(), 0);
  });

  test("a rig that misses roles is refused with what it misses", async () => {
    await reopen(CHAIN);
    const catalogue = await call("animator_motion", { operation: "catalogue" });
    const nod = catalogue.templates.find((template) => template.id === "gesture_nod");
    assert.equal(nod.supported, false);
    assert.ok(nod.missing.includes("head"), JSON.stringify(nod.missing));
    assert.deepEqual(nod.missing, ["chest", "head"]);
    const refused = await failure("animator_motion", { operation: "preview", template: "action_chop" });
    assert.equal(refused.error.code, "missing_roles");
    assert.ok(refused.error.details.missing.includes("pelvis"), JSON.stringify(refused.error.details));
    assert.equal(refused.revision, 0);
    await reopen();
  });
});

describe("atomic apply, revisions and locks", () => {
  test("one apply is one revision and one undo restores the document", async () => {
    await reopen();
    const before = await documentText();
    const applied = await call("animator_motion", {
      operation: "apply",
      base_revision: 0,
      template: "action_chop",
      controls: { clip: "chop" },
    });
    assert.equal(applied.operation, "apply");
    assert.equal(applied.revision, 1, "clip and keys commit together");
    assert.equal(applied.clip, "chop");
    assert.equal(applied.kind, "action");
    assert.equal(applied.key_count, 91);

    const keys = await call("animator_inspect", { mode: "clip_keys", clip: "chop", limit: 128 });
    assert.equal(keys.total, applied.key_count);
    assert.equal(keys.duration_s, applied.duration_s);
    const document = (await call("animator_inspect", { mode: "snapshot" })).document;
    const annotation = document.annotations.find((entry) => entry.target?.clip === "chop");
    assert.deepEqual(annotation.roles, ["action"]);
    assert.deepEqual(annotation.tags, ["parametric", "template:action_chop", "style:snappy"]);

    const undone = await call("animator_undo", { base_revision: applied.revision });
    assert.equal(undone.revision, 2);
    assert.equal(await documentText(), before, "one undo removes the whole clip");
  });

  test("a stale revision, a missing revision and an existing clip id write nothing", async () => {
    await reopen();
    const before = await documentText();
    const stale = await failure("animator_motion", { operation: "apply", base_revision: 7, template: "gesture_nod" });
    assert.equal(stale.error.code, "stale_revision");
    assert.equal(stale.error.expected, 7);
    assert.equal(stale.error.actual, 0);
    const missing = await failure("animator_motion", { operation: "apply", template: "gesture_nod" });
    assert.equal(missing.error.code, "invalid_argument");
    assert.equal(await documentText(), before);

    const first = await call("animator_motion", {
      operation: "apply",
      base_revision: 0,
      template: "gesture_nod",
      controls: { clip: "nod" },
    });
    const afterFirst = await documentText();
    // A second apply must not repoint an existing clip, even at a valid revision.
    const duplicate = await failure("animator_motion", {
      operation: "apply",
      base_revision: first.revision,
      template: "gesture_point",
      controls: { clip: "nod" },
    });
    assert.equal(duplicate.error.code, "invalid_argument");
    assert.match(duplicate.error.message, /already exists/);
    assert.equal(await documentText(), afterFirst);
    assert.equal(await revision(), first.revision, "a refusal does not advance the revision");
  });

  test("a bone lock refuses the whole clip atomically", async () => {
    await reopen();
    const locked = await call("animator_apply", {
      base_revision: 0,
      command: { type: "set_locked_bones", nodes: ["hand_r"] },
    });
    const beforeWaves = await documentText();
    const refused = await failure("animator_motion", {
      operation: "apply",
      base_revision: locked.revision,
      template: "gesture_wave",
      controls: { clip: "wave" },
    });
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(refused.error.message, /locked/);
    assert.equal(await documentText(), beforeWaves, "a refused clip writes nothing");
    const unlocked = await call("animator_apply", {
      base_revision: locked.revision,
      command: { type: "set_locked_bones", nodes: [] },
    });

    // A track lock names an existing clip and this operation never rewrites
    // one, so the boundary is worth pinning: locking the `nod` head track keeps
    // that clip protected while a new clip that also keys the head is allowed.
    const nod = await call("animator_motion", {
      operation: "apply",
      base_revision: unlocked.revision,
      template: "gesture_nod",
      controls: { clip: "nod" },
    });
    const trackLocked = await call("animator_apply", {
      base_revision: nod.revision,
      command: { type: "set_locked_tracks", tracks: [{ clip: "nod", node: "head" }] },
    });
    const beforeOther = await documentText();
    const other = await call("animator_motion", {
      operation: "apply",
      base_revision: trackLocked.revision,
      template: "gesture_point",
      controls: { clip: "point" },
    });
    assert.equal(other.revision, trackLocked.revision + 1);
    assert.notEqual(await documentText(), beforeOther);
    const overwritten = await failure("animator_motion", {
      operation: "apply",
      base_revision: other.revision,
      template: "gesture_nod",
      controls: { clip: "nod" },
    });
    assert.match(overwritten.error.message, /already exists/);
  });
});

describe("the client-side layer on the same server", () => {
  test("applyMotion drives patch then keys and reports the failing stage", async () => {
    const { applyMotion, buildMotion } = await import("../parametric-motion.mjs");
    await reopen();
    const document = (await call("animator_inspect", { mode: "snapshot" })).document;
    const server = { call: async (name, args) => (await callRaw(name, args)).envelope };

    const built = buildMotion(document, { template: "gesture_point", controls: { clip: "point" } });
    assert.equal(built.ok, true);
    const applied = await applyMotion(server, 0, { document, template: "gesture_point", controls: { clip: "point" } });
    assert.equal(applied.ok, true, JSON.stringify(applied.error));
    assert.equal(applied.create_revision, 1);
    assert.equal(applied.revision, 2, "the two-tool path is two revisions");

    // A lock taken between the two stages fails the second one and leaves the
    // created clip keyless, which is exactly what the layer reports.
    const locked = await call("animator_apply", {
      base_revision: applied.revision,
      command: { type: "set_locked_bones", nodes: ["hand_r"] },
    });
    const partial = await applyMotion(server, locked.revision, {
      document,
      template: "gesture_wave",
      controls: { clip: "partial_wave" },
    });
    assert.equal(partial.ok, false);
    assert.equal(partial.stage, "keys");
    assert.equal(partial.revision, locked.revision + 1, "the key stage ran at the revision the patch returned");
    assert.match(JSON.stringify(partial.error), /locked/);
    const page = await call("animator_inspect", { mode: "clip_keys", clip: "partial_wave", limit: 8 });
    assert.equal(page.total, 0, "the refused batch left no key behind");
    await call("animator_apply", { base_revision: partial.revision, command: { type: "set_locked_bones", nodes: [] } });
  });

  test("the shared operation and the layer agree on the same clip", async () => {
    const { buildMotion, clipOf } = await import("../parametric-motion.mjs");
    await reopen();
    const document = (await call("animator_inspect", { mode: "snapshot" })).document;
    const built = buildMotion(document, { template: "gesture_shrug", controls: { clip: "shrug" } });
    assert.equal(built.ok, true);
    const applied = await call("animator_motion", {
      operation: "apply",
      base_revision: 0,
      template: "gesture_shrug",
      controls: { clip: "shrug" },
    });
    assert.equal(applied.key_count, built.commands.length);
    assert.equal(applied.track_count, clipOf(built).transform_tracks.length);
    const written = (await call("animator_inspect", { mode: "snapshot" })).document.clips.find(
      (entry) => entry.id === "shrug",
    );
    assert.deepEqual(written.transform_tracks, clipOf(built).transform_tracks);
  });
});

describe("measured reference poses", () => {
  /** Apply one preset, sample the world, undo, and report the measurements. */
  async function measure(preset) {
    const base = await revision();
    const applied = await call("animator_motion", { operation: "apply", base_revision: base, preset });
    const sample = await call("animator_sample", {
      skin: "humanoid",
      time_s: 0,
      nodes: ["head", "chest", "pelvis", "foot_l", "hand_r"],
    });
    const world = Object.fromEntries(sample.sample.nodes.map((node) => [node.id, node.world]));
    const degrees = (matrix) => Number(((Math.atan2(matrix.m12, matrix.m11) * 180) / Math.PI).toFixed(3));
    const undone = await call("animator_undo", { base_revision: applied.revision });
    assert.equal(undone.ok, true);
    return {
      head_deg: degrees(world.head),
      chest_deg: degrees(world.chest),
      head_y: Number(world.head.ty.toFixed(3)),
      pelvis_y: Number(world.pelvis.ty.toFixed(3)),
      foot_y: Number(world.foot_l.ty.toFixed(3)),
      hand_x: Number(world.hand_r.tx.toFixed(3)),
      hand_y: Number(world.hand_r.ty.toFixed(3)),
    };
  }

  test("the rest stance keeps the feet planted and the head level", async () => {
    await reopen();
    const rest = await measure("neutral");
    assert.deepEqual(rest, {
      head_deg: -90,
      chest_deg: -90,
      head_y: 88,
      pelvis_y: 52,
      foot_y: 2,
      hand_x: 8,
      hand_y: 50,
    });
  });

  test("the directional head cue shows where a nod points", async () => {
    await reopen();
    // The cue is a tinted rect on the head's +X axis. A circle reads the same
    // after any rotation, so this is what separates a nod from a crouch.
    const cueOf = async (preset) => {
      const base = await revision();
      const applied = await call("animator_motion", { operation: "apply", base_revision: base, preset });
      const sample = await call("animator_sample", { skin: "humanoid", time_s: 0 });
      const face = sample.sample.drawables.find((drawable) => drawable.attachment_id === "head_face");
      const tinted = sample.sample.drawables.filter(
        (drawable) => !(drawable.tint.r === 1 && drawable.tint.g === 1 && drawable.tint.b === 1),
      );
      await call("animator_undo", { base_revision: applied.revision });
      return {
        x: Number(face.attachment_world.tx.toFixed(3)),
        y: Number(face.attachment_world.ty.toFixed(3)),
        tint: face.tint,
        drawables: sample.sample.drawables.length,
        tinted: tinted.length,
      };
    };

    const rest = await cueOf("neutral");
    const crouch = await cueOf("anticipation");
    const nod = await cueOf("nod_down");
    const strike = await cueOf("strike_deep");

    assert.deepEqual(rest.tint, { r: 1, g: 0.42, b: 0.2, a: 1 });
    assert.equal(rest.drawables, 16);
    assert.equal(rest.tinted, rest.drawables, "every part carries its own tint");
    assert.deepEqual([rest.x, rest.y], [0, 105]);
    // A nod tips the cue forward by 7.8 units while staying near the rest
    // height; the anticipation crouch lowers the whole head by 8 units.
    assert.deepEqual([nod.x, nod.y], [7.763, 103.691]);
    assert.deepEqual([crouch.x, crouch.y], [6.524, 97.054]);
    assert.ok(nod.y - crouch.y > 6, "the nod keeps the head up where the crouch does not");
    assert.deepEqual([strike.x, strike.y], [19.796, 95.435], "a deep strike drives the cue far forward");
  });

  test("a nod and a deep strike are measurably apart from rest and anticipation", async () => {
    await reopen();
    const anticipation = await measure("anticipation");
    const nod = await measure("nod_down");
    const strike = await measure("strike_deep");

    // The head is the only channel a nod moves, and the directional cue follows
    // its world rotation: a chin drop turns the +X cue down by 22.3 degrees.
    assert.equal(nod.head_deg, -67.655);
    assert.ok(Math.abs(nod.head_deg - -90) > 20, "a nod is 22 degrees from rest");
    assert.ok(Math.abs(nod.head_deg - anticipation.head_deg) > 15, "a nod is not an anticipation");
    assert.equal(nod.chest_deg, -87.135, "a nod barely moves the chest");
    assert.equal(nod.pelvis_y, 52, "a nod keeps the hips planted");
    assert.equal(nod.foot_y, 2);

    // A deep strike folds the chest and drops the hips, unlike anticipation,
    // which sinks the hips but keeps the head up.
    assert.equal(strike.chest_deg, -68.228);
    assert.equal(strike.head_deg, -53.331);
    assert.ok(Math.abs(strike.chest_deg - anticipation.chest_deg) > 10);
    assert.ok(Math.abs(strike.head_deg - anticipation.head_deg) > 30);
    assert.ok(strike.pelvis_y > anticipation.pelvis_y, "the strike settles above the anticipation crouch");
    assert.ok(Math.abs(strike.pelvis_y - anticipation.pelvis_y) > 2, "the two vertical shapes differ");
    assert.deepEqual([strike.hand_x, strike.hand_y], [42.724, 54.732], "the hand finishes ahead of the hips");
    assert.equal(strike.foot_y, 2, "both poses keep the support foot on the floor");
  });
});
