// Isolated MCP stdio protocol regression for the modifier stack.
//
// Drives the standalone server over real JSON-RPC over stdin/stdout (no bridge,
// no network, no browser) and exercises the seven modifier command variants of
// the canonical `Command` object through `animator_apply`: `add_constraint`,
// `update_constraint`, `move_constraint`, `delete_constraint`,
// `set_influence_key`, `remove_influence_key` and `bake_modifiers`.
//
// Usage:
//   node animator/editor/tests/stack-mcp.mjs
//
// Node built-ins only. The fixture is the tracked schema v1 rig, so the run also
// proves the v1 -> v2 upgrade that influence keys and baking require, and it
// compares runtime solved poses before and after a bake.

import assert from "node:assert/strict";
import { spawnServer } from "./mcp-process.mjs";
import { readFile } from "node:fs/promises";

const fixture = new URL("../../crates/schema/tests/fixtures/rig_v1.json", import.meta.url);
const rig = await readFile(fixture, "utf8");

const child = spawnServer({ stdio: ["pipe", "pipe", "pipe"] });
const stderr = [];
child.stderr.on("data", chunk => stderr.push(chunk.toString()));
let buffer = "";
let nextId = 0;
const waiting = new Map();
child.stdout.on("data", chunk => {
  buffer += chunk;
  for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    assert.equal(message.jsonrpc, "2.0");
    const settle = waiting.get(message.id);
    assert.ok(settle, `unexpected response id ${message.id}`);
    waiting.delete(message.id);
    settle(message);
  }
});
child.stdin.on("error", () => {});
const exit = new Promise(resolve => child.on("exit", (code, signal) => resolve({ code, signal })));

function rpc(method, params) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout on ${method}`)), 10_000);
    waiting.set(id, message => { clearTimeout(timer); resolve(message); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

function notify(method, params) {
  const message = { jsonrpc: "2.0", method };
  if (params !== undefined) message.params = params;
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

// Every tool returns one canonical JSON envelope in a single text content item.
async function tool(name, args) {
  const message = await rpc("tools/call", { name, arguments: args });
  assert.ok(message.result, `${name} returned ${JSON.stringify(message)}`);
  assert.equal(message.result.content.length, 1, `${name} content length`);
  assert.equal(message.result.content[0].type, "text");
  return { envelope: JSON.parse(message.result.content[0].text), isError: message.result.isError === true };
}

async function ok(name, args) {
  const { envelope, isError } = await tool(name, args);
  assert.equal(isError, false, `${name} failed: ${JSON.stringify(envelope)}`);
  assert.equal(envelope.ok, true, `${name} error: ${JSON.stringify(envelope)}`);
  return envelope;
}

async function failure(name, args, code) {
  const { envelope, isError } = await tool(name, args);
  assert.equal(isError, true, `${name} should fail: ${JSON.stringify(envelope)}`);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, code, JSON.stringify(envelope.error));
  return envelope;
}

// One revisioned `Command` through `animator_apply`, asserting the revision bump.
async function apply(command, base) {
  const envelope = await ok("animator_apply", { base_revision: base, command });
  assert.equal(envelope.revision, base + 1, `${command.type} revision`);
  return envelope.revision;
}

async function summary() {
  return (await ok("animator_inspect", { mode: "summary" })).summary;
}

async function document(revision) {
  const envelope = await ok("animator_inspect", { mode: "snapshot" });
  assert.equal(envelope.revision, revision, "snapshot revision");
  return envelope.document;
}

// Solved node transforms (`world`) plus solved local values, keyed by node id.
async function pose(revision, time_s) {
  const envelope = await ok("animator_sample", { clip: "idle", skin: "default", time_s });
  assert.equal(envelope.revision, revision, "sample revision");
  const sample = envelope.sample;
  assert.equal(sample.clip, "idle");
  assert.equal(sample.skin, "default");
  // A looping clip wraps: the sampler reports time 0 for a request at exactly
  // the 1 s duration instead of echoing 1.
  const echoed = Math.abs(sample.time_s - time_s) < 1e-12 || (time_s === 1 && sample.time_s === 0);
  assert.ok(echoed, `sample time echo ${sample.time_s} for ${time_s}`);
  const nodes = new Map(sample.nodes.map(node => [node.id, node]));
  return { sample, nodes, drawables: sample.drawables };
}

function close(a, b, tolerance, label) {
  assert.equal(typeof a, "number", `${label} is a number`);
  assert.equal(typeof b, "number", `${label} is a number`);
  assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} != ${b}`);
}

function closePose(before, after, tolerance, label) {
  assert.deepEqual([...after.nodes.keys()], [...before.nodes.keys()], `${label} node ids`);
  for (const [id, node] of before.nodes) {
    const other = after.nodes.get(id);
    assert.equal(other.parent, node.parent, `${label} ${id} parent`);
    for (const channel of ["m11", "m12", "m21", "m22", "tx", "ty"]) {
      close(node.world[channel], other.world[channel], tolerance, `${label} ${id}.world.${channel}`);
    }
    close(node.local.translation.x, other.local.translation.x, tolerance, `${label} ${id}.tx`);
    close(node.local.translation.y, other.local.translation.y, tolerance, `${label} ${id}.ty`);
    close(node.local.rotation_rad, other.local.rotation_rad, tolerance, `${label} ${id}.rot`);
    close(node.local.scale.x, other.local.scale.x, tolerance, `${label} ${id}.sx`);
    close(node.local.scale.y, other.local.scale.y, tolerance, `${label} ${id}.sy`);
  }
}

// A pose is "different" when at least one solved world component moved beyond
// tolerance; comparing equality of numbers only would hide a silent no-op.
function moved(before, after, tolerance) {
  for (const [id, node] of before.nodes) {
    const other = after.nodes.get(id);
    for (const channel of ["tx", "ty", "m11", "m12"]) {
      if (Math.abs(node.world[channel] - other.world[channel]) > tolerance) return `${id}.world.${channel}`;
    }
    if (Math.abs(node.local.rotation_rad - other.local.rotation_rad) > tolerance) return `${id}.rotation_rad`;
  }
  return null;
}

try {
  const initialized = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "avengine-stack-mcp", version: "1" },
  });
  assert.equal(initialized.result.protocolVersion, "2025-06-18");
  assert.equal(initialized.result.serverInfo.name, "avengine-animator-mcp");
  notify("notifications/initialized");
  const pong = await rpc("ping", {});
  assert.deepEqual(pong.result, {});

  const listed = await rpc("tools/list", {});
  const tools = listed.result.tools;
  assert.deepEqual(tools.map(entry => entry.name).sort(), [
    "animator_analyze", "animator_apply", "animator_checkpoint", "animator_export", "animator_generate",
    "animator_inspect", "animator_open", "animator_patch", "animator_reach", "animator_redo",
    "animator_sample", "animator_select", "animator_undo", "animator_variants",
  ]);

  // `tools/list` advertises both apply request shapes as references into one
  // shared definition set, so every `Command` variant and constraint kind is
  // discoverable from the MCP schema itself.
  const applySchema = tools.find(entry => entry.name === "animator_apply").inputSchema;
  assert.deepEqual(applySchema.properties.command, { $ref: "#/$defs/command" });
  assert.deepEqual(applySchema.properties.commands, {
    type: "array",
    items: { $ref: "#/$defs/command" },
  });
  const refs = [];
  const collect = value => {
    if (Array.isArray(value)) return value.forEach(collect);
    if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (key === "$ref") refs.push(item);
        collect(item);
      }
    }
  };
  collect(applySchema);
  assert.ok(refs.length > 0);
  for (const ref of refs) {
    assert.match(ref, /^#\/\$defs\/[A-Za-z][A-Za-z0-9_]*$/);
    assert.ok(applySchema.$defs[ref.slice("#/$defs/".length)], `${ref} resolves`);
  }
  assert.deepEqual(applySchema.$defs.command.oneOf.map(variant => variant.properties.type.const), [
    "replace_document", "set_keyframe", "move_keyframe", "remove_keyframe",
    "set_node_inheritance", "set_node_parent",
    "add_constraint", "update_constraint", "move_constraint", "delete_constraint",
    "set_symmetric_pair", "remove_symmetric_pair",
    "set_slot_range_mask", "remove_slot_range_mask",
    "set_contact_point", "remove_contact_point",
    "set_influence_key", "remove_influence_key", "bake_modifiers",
    "bake_procedural_motion", "bake_motion_variant",
    "convert_image_attachment_to_mesh", "set_mesh_vertex_weights",
    "assign_automatic_mesh_weights", "normalize_mesh_weights",
    "smooth_mesh_weights", "prune_mesh_weights", "set_mesh_weight_locks",
    "create_linked_mesh_attachment", "detach_linked_mesh_attachment",
    "set_mesh_deform_key", "move_mesh_deform_key", "remove_mesh_deform_key",
    "move_mesh_vertex", "insert_mesh_vertex", "remove_mesh_vertex",
    "flip_mesh_diagonal", "set_mesh_corrective_shape", "remove_mesh_corrective_shape",
    "switch_two_bone_ik_to_fk", "switch_two_bone_fk_to_ik",
    "filter_clip_motion", "simplify_clip_motion", "repair_clip_loop_seam",
    "correct_contact_drift", "set_locked_bones", "set_locked_tracks",
    "set_locked_keys", "set_locked_time_ranges", "apply_proposed_edits", "batch",
  ]);
  assert.deepEqual(applySchema.$defs.kinds.oneOf.map(variant => variant.properties.kind.const), [
    "ik", "transform", "look_at", "rotation_limit", "spring_bone", "foot_lock",
    "two_bone_ik", "copy_transform", "bone_path", "parameter_driver", "weighted_path",
  ]);

  // Open the tracked schema v1 fixture: JSON is detected by the leading brace.
  const opened = await ok("animator_open", { content: rig });
  assert.equal(opened.revision, 0);
  assert.equal(opened.format, "json");
  assert.equal(opened.summary.schema_version, 1);
  assert.equal(opened.summary.name, "geometric_rig_v1");
  assert.equal(opened.summary.constraint_count, 2);
  assert.deepEqual(opened.summary.node_ids, ["root", "body", "arm", "ik_target"]);
  assert.deepEqual(opened.summary.clip_ids, ["idle"]);
  let revision = opened.revision;

  // A v1 fixture only carries `ik` and `transform`, so the reparenting
  // `copy_transform` modifier below is what forces the v2 upgrade.
  let snapshot = await document(revision);
  assert.equal(snapshot.schema_version, 1);
  assert.deepEqual(snapshot.constraints.map(entry => entry.id), ["upper_ik", "target_follow"]);

  // A rejected modifier command is a normal tool error and leaves the store
  // untouched: no revision bump and no partial constraint.
  const rejected = await failure("animator_apply", {
    base_revision: revision,
    command: {
      type: "add_constraint",
      id: "look",
      name: "Look",
      enabled: true,
      kind: { kind: "look_at", node: "head", target: { x: 0, y: 10 }, offset_rad: 0, max_angle_rad: null },
    },
  }, "invalid_document");
  assert.equal(rejected.revision, 0);
  assert.equal(rejected.error.variant, "UnknownReference");
  assert.match(rejected.error.message, /constraints\[2\]\.kind\.node: unknown node reference "head"/);
  assert.equal((await summary()).constraint_count, 2);

  // 1/7 add_constraint. `copy_transform` is v2-only, so this also upgrades the
  // document to schema v2 in the same revision while keeping both v1 entries.
  revision = await apply({
    type: "add_constraint",
    id: "body_copy",
    name: "Body Copy",
    enabled: true,
    blend: 0.5,
    kind: {
      kind: "copy_transform",
      source: "body",
      target: "ik_target",
      coefficients: { translation_x: 1, translation_y: 0.5, rotation: 0, scale_x: 1, scale_y: 1 },
    },
  }, revision);
  snapshot = await document(revision);
  assert.equal(snapshot.schema_version, 2);
  assert.deepEqual(snapshot.constraints.map(entry => entry.id), ["upper_ik", "target_follow", "body_copy"]);
  assert.deepEqual(snapshot.constraints[2].kind, {
    kind: "copy_transform",
    source: "body",
    target: "ik_target",
    coefficients: { translation_x: 1, translation_y: 0.5, rotation: 0, scale_x: 1, scale_y: 1 },
  });

  // 2/7 update_constraint: only the supplied fields change; the rest stay.
  revision = await apply({
    type: "update_constraint",
    id: "body_copy",
    name: "Body Mirror",
    enabled: false,
    blend: 0.25,
  }, revision);
  snapshot = await document(revision);
  const updated = snapshot.constraints[2];
  assert.equal(updated.name, "Body Mirror");
  assert.equal(updated.enabled, false);
  assert.equal(updated.blend, 0.25);
  assert.equal(updated.kind.kind, "copy_transform");
  assert.equal(updated.kind.target, "ik_target");

  // 3/7 move_constraint: -1 moves the entry one slot earlier in stack order.
  revision = await apply({ type: "move_constraint", id: "body_copy", direction: -1 }, revision);
  snapshot = await document(revision);
  assert.deepEqual(snapshot.constraints.map(entry => entry.id), ["upper_ik", "body_copy", "target_follow"]);

  // 4/7 set_influence_key on a v1-opened document: the clip gains a keyed
  // influence track and the document stays v2.
  revision = await apply({
    type: "set_influence_key",
    clip: "idle",
    constraint: "body_copy",
    time_s: 0.5,
    value: 0.75,
    interpolation: { mode: "linear" },
  }, revision);
  snapshot = await document(revision);
  assert.equal(snapshot.schema_version, 2);
  let clip = snapshot.clips.find(entry => entry.id === "idle");
  assert.deepEqual(clip.influence_tracks, [
    { constraint: "body_copy", keys: [{ time_s: 0.5, value: 0.75, interpolation: { mode: "linear" } }] },
  ]);

  // 5/7 remove_influence_key removes the key; `influence_tracks` also has
  // `skip_serializing_if = "Vec::is_empty"`, so an empty list is omitted from
  // the snapshot instead of appearing as `[]`.
  revision = await apply({
    type: "remove_influence_key",
    clip: "idle",
    constraint: "body_copy",
    time_s: 0.5,
  }, revision);
  snapshot = await document(revision);
  clip = snapshot.clips.find(entry => entry.id === "idle");
  assert.equal(clip.influence_tracks, undefined);

  // Keyed influence for the bake, expressed as plain fractions of the stack
  // entry's own `blend`. Baking samples this curve at the clip frame rate.
  revision = await apply({
    type: "set_influence_key",
    clip: "idle",
    constraint: "body_copy",
    time_s: 0,
    value: 0,
    interpolation: { mode: "linear" },
  }, revision);
  revision = await apply({
    type: "set_influence_key",
    clip: "idle",
    constraint: "body_copy",
    time_s: 1,
    value: 1,
    interpolation: { mode: "linear" },
  }, revision);
  snapshot = await document(revision);
  clip = snapshot.clips.find(entry => entry.id === "idle");
  assert.deepEqual(clip.influence_tracks, [{
    constraint: "body_copy",
    keys: [
      { time_s: 0, value: 0, interpolation: { mode: "linear" } },
      { time_s: 1, value: 1, interpolation: { mode: "linear" } },
    ],
  }]);

  // The modifier stack must actually reach the solved pose: disabling the enabled
  // v1 `ik` entry moves the solved nodes, enabling it again restores them. This
  // is what makes the post-bake comparison below meaningful.
  const ikOn = await pose(revision, 0.5);
  revision = await apply({ type: "update_constraint", id: "upper_ik", enabled: false }, revision);
  const ikOff = await pose(revision, 0.5);
  const disabledMoves = moved(ikOn, ikOff, 1e-12);
  assert.ok(disabledMoves, "disabling the enabled ik modifier must change the solved pose");
  revision = await apply({ type: "update_constraint", id: "upper_ik", enabled: true }, revision);
  const ikBack = await pose(revision, 0.5);
  closePose(ikOn, ikBack, 1e-12, "re-enabled ik");

  // Stale revision: the base must equal the store revision, and the rejected
  // command reports both numbers and keeps the current revision.
  const stale = await failure("animator_apply", {
    base_revision: revision - 1,
    command: { type: "delete_constraint", id: "body_copy" },
  }, "stale_revision");
  assert.equal(stale.revision, revision);
  assert.equal(stale.error.expected, revision - 1);
  assert.equal(stale.error.actual, revision);
  assert.equal((await summary()).constraint_count, 3);

  // 7/7 bake_modifiers: solve the stack into per-frame local transform keys.
  // Frame-aligned times land exactly on a baked key; 0.25 s falls between the
  // keys written for frames 7 and 8 and is checked separately below.
  const bakeTimes = [0, 3 / 30, 0.5, 1];
  const beforeBake = [];
  for (const time of bakeTimes) beforeBake.push(await pose(revision, time));
  const midFrameBeforeBake = await pose(revision, 0.25);
  const beforeBakeRevision = revision;
  revision = await apply({ type: "bake_modifiers", clip: "idle", fps: 30 }, revision);
  assert.equal(revision, beforeBakeRevision + 1);
  snapshot = await document(revision);
  assert.equal(snapshot.schema_version, 2);
  clip = snapshot.clips.find(entry => entry.id === "idle");
  assert.equal(clip.duration_s, 1);
  assert.equal(clip.looping, true);
  assert.equal(clip.mask, null, "bake clears the clip mask so every solved joint is kept");
  assert.equal(clip.transform_tracks.length, snapshot.skeleton.nodes.length);
  assert.deepEqual(clip.transform_tracks.map(track => track.node), snapshot.skeleton.nodes.map(node => node.id));
  // 1 s at 30 fps is 30 intervals plus the exact endpoint; keys are linear.
  for (const track of clip.transform_tracks) {
    for (const channel of ["translation", "rotation", "scale"]) {
      assert.equal(track[channel].length, 31, `${track.node}.${channel} key count`);
      assert.ok(track[channel].every(key => key.interpolation.mode === "linear"));
      assert.equal(track[channel][0].time_s, 0);
      assert.equal(track[channel][30].time_s, 1);
      assert.ok(track[channel].every((key, index) => index === 0 || key.time_s > track[channel][index - 1].time_s));
    }
  }
  // v2 influence data after the bake: one constant zero key per stack entry on
  // this clip only, so the baked pose is not re-solved by the live stack.
  assert.equal(clip.influence_tracks.length, snapshot.constraints.length);
  for (const [index, track] of clip.influence_tracks.entries()) {
    assert.equal(track.constraint, snapshot.constraints[index].id);
    assert.deepEqual(track.keys, [{ time_s: 0, value: 0, interpolation: { mode: "linear" } }]);
  }
  // Constraint definitions survive the bake; only the clip is rewritten.
  assert.deepEqual(snapshot.constraints.map(entry => entry.id), ["upper_ik", "body_copy", "target_follow"]);

  // Solved-pose parity: on frame-aligned times sampling the baked clip must
  // reproduce the live stack's solved locals and world matrices exactly, and the
  // drawables stay identical.
  for (const [index, time] of bakeTimes.entries()) {
    const after = await pose(revision, time);
    closePose(beforeBake[index], after, 1e-12, `baked parity at ${time}s`);
    assert.equal(after.drawables.length, beforeBake[index].drawables.length, `drawables at ${time}s`);
    for (const [slot, drawable] of after.drawables.entries()) {
      const original = beforeBake[index].drawables[slot];
      assert.equal(drawable.attachment_id, original.attachment_id);
      assert.equal(drawable.draw_order, original.draw_order);
      close(drawable.attachment_world.tx, original.attachment_world.tx, 1e-9, `drawable tx at ${time}s`);
      close(drawable.attachment_world.ty, original.attachment_world.ty, 1e-9, `drawable ty at ${time}s`);
    }
  }

  // Between two baked frames the runtime interpolates the solved local keys
  // linearly, so a mid-frame sample tracks the live stack only approximately.
  // At 0.25 s (between the frame 7 and 8 keys) the worst solved difference stays
  // below 1e-4, which is why a bake is exact on its own frame times and
  // approximate in between.
  const midFrameAfterBake = await pose(revision, 0.25);
  let worstMidFrame = 0;
  for (const [id, node] of midFrameBeforeBake.nodes) {
    const other = midFrameAfterBake.nodes.get(id);
    for (const channel of ["m11", "m12", "m21", "m22", "tx", "ty"]) {
      worstMidFrame = Math.max(worstMidFrame, Math.abs(node.world[channel] - other.world[channel]));
    }
    for (const channel of ["x", "y"]) {
      worstMidFrame = Math.max(worstMidFrame, Math.abs(node.local.translation[channel] - other.local.translation[channel]));
      worstMidFrame = Math.max(worstMidFrame, Math.abs(node.local.scale[channel] - other.local.scale[channel]));
    }
    worstMidFrame = Math.max(worstMidFrame, Math.abs(node.local.rotation_rad - other.local.rotation_rad));
  }
  assert.ok(worstMidFrame > 0, "mid-frame parity is an approximation, not an exact hit");
  assert.ok(worstMidFrame < 1e-4, `mid-frame deviation ${worstMidFrame}`);

  // Loop wrap
  // Loop wrap: the same 1 s request the bake writes as its exact endpoint key
  // samples as time 0, so the wrapped pose must equal the 0 s pose.
  closePose(await pose(revision, 0), await pose(revision, 1), 1e-12, "loop wrap at 1s");

  // 6/7 delete_constraint removes a stack entry and cleans its influence track in
  // every clip in the same revision. Deleting it twice is an `unknown_id`
  // failure that leaves the document unchanged.
  const bakedBeforeDelete = snapshot;
  revision = await apply({ type: "delete_constraint", id: "body_copy" }, revision);
  snapshot = await document(revision);
  assert.deepEqual(snapshot.constraints.map(entry => entry.id), ["upper_ik", "target_follow"]);
  const cleaned = snapshot.clips.find(entry => entry.id === "idle");
  assert.deepEqual(cleaned.influence_tracks.map(track => track.constraint), ["upper_ik", "target_follow"]);
  assert.deepEqual(cleaned.transform_tracks, bakedBeforeDelete.clips.find(entry => entry.id === "idle").transform_tracks);
  const repeat = await failure("animator_apply", {
    base_revision: revision,
    command: { type: "delete_constraint", id: "body_copy" },
  }, "unknown_id");
  assert.equal(repeat.revision, revision);
  assert.deepEqual((await document(revision)).constraints.map(entry => entry.id), ["upper_ik", "target_follow"]);

  // undo/redo cover the modifier commands as whole revisions.
  const undone = await ok("animator_undo", { base_revision: revision });
  assert.equal(undone.revision, revision + 1);
  assert.equal((await document(undone.revision)).constraints.length, 3);
  revision = (await ok("animator_redo", { base_revision: undone.revision })).revision;
  assert.equal((await document(revision)).constraints.length, 2);

  // Export returns document text only and round-trips through animator_open.
  const exported = await ok("animator_export", { format: "json" });
  assert.equal(exported.format, "json");
  assert.equal(typeof exported.document, "string");
  const roundTripped = JSON.parse(exported.document);
  assert.equal(roundTripped.schema_version, 2);
  assert.equal(roundTripped.clips[0].influence_tracks.length, 2);
  const ron = await ok("animator_export", { format: "ron" });
  assert.equal(ron.format, "ron");
  assert.equal(typeof ron.document, "string");
  const exportedPose = await pose(revision, 0.5);
  const reopened = await ok("animator_open", { content: exported.document });
  assert.equal(reopened.revision, 0);
  assert.equal(reopened.format, "json");
  assert.equal(reopened.summary.schema_version, 2);
  assert.equal(reopened.summary.constraint_count, 2);
  const reopenedPose = await pose(0, 0.5);
  closePose(exportedPose, reopenedPose, 1e-12, "reopened export");

  assert.deepEqual(stderr, [], `stderr: ${stderr.join("")}`);
  child.stdin.end();
  const settled = await exit;
  assert.deepEqual(settled, { code: 0, signal: null }, "server exits cleanly on EOF");

  console.log(`PASS: stdio MCP, 14 tools, v1 open, 7 modifier commands, stale revision, v2 influence, bake parity (mid-frame max deviation ${worstMidFrame.toExponential(2)})`);
} catch (error) {
  child.kill();
  throw error;
}
