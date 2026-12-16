import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";

const result = await build({
  stdin: { contents: `export * from './src/modifiers/commands'; export { deletionBlock } from './src/RigSetup'`, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external", loader: { ".css": "empty" },
});
const api = {};
new Function("module", "require", result.outputFiles[0].text)(api, createRequire(import.meta.url));
const { stackCommand, addConstraint, deletionBlock } = api.exports;
const kind = { kind: "look_at", node: "head", target: { x: 5, y: 7 }, offset_rad: 0, max_angle_rad: null };
const entries = [{ id: "look_at_1" }, { id: "ik_1" }];
const check = (intent, expected) => assert.deepEqual(stackCommand(entries, intent), expected);
check({ type: "add", kind }, { type: "add_constraint", id: "look_at_2", name: "Look at", enabled: true, blend: 1, kind });
const ik = { kind: "ik", chain: ["a", "b"], target: "c" };
assert.deepEqual(addConstraint(entries, ik, "Reach", 0.2), { type: "add_constraint", id: "ik_2", enabled: true, name: "Reach", blend: 0.2, kind: ik });
const id = "look_at_1", clip = "idle";
for (const changes of [{ name: "Look" }, { enabled: false }, { blend: 0 }, { kind }])
  check({ type: "patch", id, changes }, { type: "update_constraint", id, ...changes });
for (const direction of [-1, 1]) check({ type: "move", id, direction }, { type: "move_constraint", id, direction });
check({ type: "delete", id }, { type: "delete_constraint", id });
const key = { time_s: 0.123456, value: 0.25, interpolation: { mode: "cubic_bezier", control1: { x: 0.2, y: 0.1 }, control2: { x: 0.9, y: 1 } } };
check({ type: "setKey", id, clipId: clip, key }, { type: "set_influence_key", constraint: id, clip, ...key });
check({ type: "removeKey", id, clipId: clip, time_s: key.time_s }, { type: "remove_influence_key", constraint: id, clip, time_s: key.time_s });
for (const fps of [1, 30, 120]) check({ type: "bake", clipId: clip, fps }, { type: "bake_modifiers", clip, fps });
for (const [constraint, refs] of [
  [ik, ["a", "b", "c"]],
  [{ kind: "transform", node: "a", target: "b" }, ["a", "b"]],
  [kind, ["head"]],
  [{ kind: "rotation_limit", node: "a" }, ["a"]],
  [{ kind: "spring_bone", node: "a" }, ["a"]],
  [{ kind: "foot_lock", node: "a" }, ["a"]],
  [{ kind: "two_bone_ik", root: "a", mid: "b", tip: "c", target: "d" }, ["a", "b", "c", "d"]],
  [{ kind: "copy_transform", source: "a", target: "b" }, ["a", "b"]],
]) {
  for (const enabled of [false, true]) {
    const nodes = [...refs, "5", "other"].map(id => ({ id, parent: "root" }));
    const doc = { skeleton: { nodes }, slots: [], clips: [], poses: [], masks: [], constraints: [{ enabled, kind: constraint }] };
    for (const node of nodes) assert.equal(deletionBlock(doc, node), refs.includes(node.id) ? "Used by a constraint." : undefined);
  }
}
console.log("Stack host: seven command payloads, legacy IK and eight joint deletion guards OK");
