// Data-only acceptance for automatic joint mapping. No browser, no images, no
// document mutation: the cases read the shipped example project
// (`examples/orbit/animator.ron` and its JSON demo twin) plus the synthetic rigs
// below, and call the pure helper directly.
//
//   node --test tests/joint-map.mjs
//
// The helper is transpiled in-process, so the test asserts the source that ships
// with the editor rather than a copy.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const studioRoot = resolve(editorRoot, "../..");
const source = await readFile(join(editorRoot, "src/jointMap.ts"), "utf8");
const code = ts.transpileModule(source, {
  fileName: "jointMap.ts",
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    isolatedModules: true,
  },
}).outputText;
const { jointAlias, jointTokens, normalizeJointName, oppositeSide, suggestJointMap } =
  await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);

/** Skeleton nodes only; the node block ends where the slot block begins. */
function nodesFromRon(text, rig) {
  const start = text.indexOf("nodes: [");
  const end = text.indexOf("slots:", start);
  assert.ok(start > 0 && end > start, `${rig}: no skeleton nodes block`);
  const block = text.slice(start, end);
  const pattern =
    /\bid:\s*"([^"]+)",\s*\n\s*name:\s*"([^"]*)",\s*\n\s*parent:\s*(None|Some\("([^"]+)"\))/g;
  const nodes = [...block.matchAll(pattern)].map((m) => ({
    id: m[1],
    name: m[2],
    parent: m[4] ?? null,
  }));
  assert.ok(nodes.length > 0, `${rig}: no parsed joints`);
  return nodes;
}

// A synthetic rig in the `left_upper_leg`/`left_arm` convention: the same limbs
// as the example pack under the other common naming scheme.
const classic = [
  { id: "root", name: "Root", parent: null },
  { id: "shadow", name: "Shadow", parent: "root" },
  { id: "body", name: "Body", parent: "root" },
  { id: "head", name: "Head", parent: "body" },
  { id: "left_arm", name: "LeftArm", parent: "body" },
  { id: "left_forearm", name: "LeftForearm", parent: "left_arm" },
  { id: "right_arm", name: "RightArm", parent: "body" },
  { id: "right_forearm", name: "RightForearm", parent: "right_arm" },
  { id: "left_upper_leg", name: "LeftUpperLeg", parent: "body" },
  { id: "left_lower_leg", name: "LeftLowerLeg", parent: "left_upper_leg" },
  { id: "right_upper_leg", name: "RightUpperLeg", parent: "body" },
  { id: "right_lower_leg", name: "RightLowerLeg", parent: "right_upper_leg" },
];

const legs = [
  { id: "left_leg", name: "LeftLeg", parent: "body" },
  { id: "right_leg", name: "RightLeg", parent: "body" },
];

const rigs = new Map();
rigs.set(
  "orbit",
  nodesFromRon(
    await readFile(join(studioRoot, "examples/orbit/animator.ron"), "utf8"),
    "orbit",
  ),
);
rigs.set(
  "demo",
  JSON.parse(await readFile(join(editorRoot, "demo/orbit.json"), "utf8")).skeleton
    .nodes,
);
rigs.set("classic", classic);
// One thigh joint per side plus two held props: nothing invents a counterpart.
rigs.set("props", [
  { id: "root", name: "Root", parent: null },
  { id: "shadow", name: "Shadow", parent: "root" },
  { id: "body", name: "Body", parent: "root" },
  { id: "head", name: "Head", parent: "body" },
  { id: "left_arm", name: "LeftArm", parent: "body" },
  { id: "left_forearm", name: "LeftForearm", parent: "left_arm" },
  { id: "right_arm", name: "RightArm", parent: "body" },
  { id: "right_forearm", name: "RightForearm", parent: "right_arm" },
  ...legs,
  { id: "left_lower_leg", name: "LeftLowerLeg", parent: "left_leg" },
  { id: "right_lower_leg", name: "RightLowerLeg", parent: "right_leg" },
  { id: "left_prop", name: "LeftProp", parent: "left_forearm" },
  { id: "right_prop", name: "RightProp", parent: "right_forearm" },
]);
rigs.set("single", [
  { id: "root", name: "Root", parent: null },
  { id: "body", name: "Body", parent: "root" },
  { id: "head", name: "Head", parent: "body" },
  { id: "left_arm", name: "LeftArm", parent: "body" },
  { id: "left_forearm", name: "LeftForearm", parent: "left_arm" },
  { id: "right_arm", name: "RightArm", parent: "body" },
  { id: "right_forearm", name: "RightForearm", parent: "right_arm" },
  ...legs,
]);

const ids = (rig) => rigs.get(rig).map((joint) => joint.id);
const suggest = (from, to, options) =>
  suggestJointMap(rigs.get(from), rigs.get(to), options);
const BASIS = (suggestion, joint) =>
  suggestion.matches.find((match) => match.source === joint)?.basis ?? null;

test("the example project parses into the joint vocabulary this mapping relies on", () => {
  // Counts and ordering come from the committed example project and the
  // synthetic rigs; a change that renames or drops a joint is a mapping
  // regression, not a test fixture update.
  const counts = Object.fromEntries([...rigs].map(([rig, nodes]) => [rig, nodes.length]));
  assert.deepEqual(counts, {
    orbit: 14,
    demo: 12,
    classic: 12,
    props: 14,
    single: 9,
  });
  for (const [rig, nodes] of rigs) {
    const seen = new Set();
    for (const joint of nodes) {
      assert.ok(joint.id && joint.name, `${rig}: unnamed joint`);
      assert.equal(seen.has(joint.id), false, `${rig}: duplicate joint ${joint.id}`);
      seen.add(joint.id);
    }
    for (const joint of nodes) {
      if (joint.parent) assert.ok(seen.has(joint.parent), `${rig}: ${joint.id} has an unknown parent`);
    }
  }
});

test("the example RON and its JSON twin map onto each other by id", () => {
  const suggestion = suggest("demo", "orbit");
  assert.deepEqual(
    suggestion.map,
    Object.fromEntries(ids("demo").map((id) => [id, id])),
  );
  // The RON example carries two extra joints and the JSON demo has none.
  assert.deepEqual(
    ids("orbit").filter((id) => !ids("demo").includes(id)),
    ["joint_1", "joint_2"],
  );
  assert.deepEqual(suggestion.ambiguous, []);
});

test("identity mapping keeps every joint on itself", () => {
  for (const rig of rigs.keys()) {
    const suggestion = suggest(rig, rig);
    assert.deepEqual(suggestion.map, Object.fromEntries(ids(rig).map((id) => [id, id])), rig);
    assert.deepEqual(suggestion.unmatched, [], rig);
    assert.deepEqual(suggestion.ambiguous, [], rig);
    for (const joint of ids(rig)) assert.equal(BASIS(suggestion, joint), "id", `${rig} ${joint}`);
  }
});

test("the underscore rig transfers onto the single-joint rig by id, then by thigh alias", () => {
  const suggestion = suggest("classic", "props");
  assert.deepEqual(suggestion.map, {
    root: "root",
    shadow: "shadow",
    left_upper_leg: "left_leg",
    left_lower_leg: "left_lower_leg",
    right_upper_leg: "right_leg",
    right_lower_leg: "right_lower_leg",
    right_arm: "right_arm",
    right_forearm: "right_forearm",
    body: "body",
    head: "head",
    left_arm: "left_arm",
    left_forearm: "left_forearm",
  });
  assert.deepEqual(suggestion.unmatched, []);
  assert.equal(BASIS(suggestion, "left_upper_leg"), "role");
  assert.equal(BASIS(suggestion, "left_arm"), "id");
  // The held props have no counterpart on the source rig; the mapping never
  // invents one.
  assert.deepEqual(
    suggest("props", "classic").unmatched,
    ["left_prop", "right_prop"],
  );
});

test("dot-side and underscore-side conventions meet on the same limb only", () => {
  const suggestion = suggest("demo", "classic");
  const expected = {
    "upper_arm.L": "left_arm",
    "upper_arm.R": "right_arm",
    "forearm.L": "left_forearm",
    "forearm.R": "right_forearm",
    "thigh.L": "left_upper_leg",
    "thigh.R": "right_upper_leg",
    "shin.L": "left_lower_leg",
    "shin.R": "right_lower_leg",
    root: "root",
    head: "head",
    // The pelvis is the body root and wins the torso rank over the chest.
    pelvis: "body",
  };
  for (const [from, to] of Object.entries(expected)) {
    assert.equal(suggestion.map[from], to, from);
  }
  assert.equal(suggestion.map.chest, undefined);
  assert.deepEqual(
    suggestion.matches.filter((match) => match.source === "chest")[0]?.candidates ?? [],
    [],
  );
  assert.deepEqual(suggestion.unmatched, ["chest"]);
  assert.deepEqual(
    suggestion.matches.find((match) => match.source === "chest")?.target,
    null,
  );
});

test("the opposite limb is never a candidate, even as the only choice", () => {
  const source = [{ id: "left_leg", name: "LeftLeg" }];
  const target = [{ id: "right_leg", name: "RightLeg" }];
  const suggestion = suggestJointMap(source, target);
  assert.deepEqual(suggestion.map, {});
  assert.deepEqual(suggestion.unmatched, ["left_leg"]);
  assert.deepEqual(suggestion.ambiguous, []);
  // An unsided joint is not guessed onto either side of a paired limb.
  const unsided = suggestJointMap(
    [{ id: "arm", name: "Arm" }],
    [{ id: "left_arm", name: "LeftArm" }, { id: "right_arm", name: "RightArm" }],
  );
  assert.deepEqual(unsided.map, {});
});

test("two equally good candidates stay manual instead of guessing", () => {
  // Synthetic pairing of both conventions: no committed rig has two left
  // thighs, which is exactly the case the helper must refuse to resolve.
  const ambiguous = suggestJointMap(
    [{ id: "left_leg", name: "LeftLeg" }],
    [
      { id: "left_upper_leg", name: "LeftUpperLeg" },
      { id: "left_thigh", name: "LeftThigh" },
    ],
  );
  assert.deepEqual(ambiguous.map, {});
  assert.deepEqual(ambiguous.ambiguous, [
    { source: "left_leg", candidates: ["left_upper_leg", "left_thigh"] },
  ]);
  // Two sources with the same rank on one target resolve to neither.
  const contested = suggestJointMap(
    [{ id: "body", name: "Body" }, { id: "pelvis", name: "Pelvis" }],
    [{ id: "hips", name: "Hips" }],
  );
  assert.deepEqual(contested.map, {});
  assert.deepEqual(contested.conflicts, [{ target: "hips", sources: ["body", "pelvis"] }]);
});

test("overrides are preserved and still claim each target once", () => {
  const target = ids("classic");
  const suggestion = suggest("demo", "classic", {
    overrides: { "upper_arm.L": "head", chest: "left_upper_leg" },
  });
  assert.equal(suggestion.map["upper_arm.L"], "head");
  assert.equal(BASIS(suggestion, "upper_arm.L"), "override");
  assert.equal(suggestion.map.chest, "left_upper_leg");
  assert.equal(suggestion.map.head, undefined, "head was taken by an override");
  const taken = Object.values(suggestion.map);
  assert.equal(new Set(taken).size, taken.length, "no duplicate target");
  for (const value of taken) assert.ok(target.includes(value), value);
  const rejected = suggest("demo", "classic", {
    overrides: { chest: "not_a_joint" },
  });
  assert.deepEqual(rejected.rejected, [
    { source: "chest", target: "not_a_joint", reason: "target-unavailable" },
  ]);
  // Document order decides between two overrides on one target, and the loser
  // is reported rather than silently remapped.
  const duplicate = suggest("demo", "classic", {
    overrides: { chest: "body", pelvis: "body" },
  });
  assert.equal(duplicate.map.pelvis, "body");
  assert.equal(duplicate.map.chest, undefined);
  assert.deepEqual(duplicate.conflicts, [{ target: "body", sources: ["pelvis", "chest"] }]);
});

test("a subset selection maps only the requested joints", () => {
  const suggestion = suggest("demo", "single", { only: ["forearm.R", "thigh.L"] });
  // The single-joint rig has one thigh joint per side, named `left_leg`.
  assert.deepEqual(suggestion.map, { "forearm.R": "right_forearm", "thigh.L": "left_leg" });
  assert.deepEqual(suggestion.unmatched, []);
});

test("every rig pair yields a safe partial map", () => {
  for (const from of rigs.keys()) {
    for (const to of rigs.keys()) {
      const suggestion = suggest(from, to);
      const sourceIds = ids(from);
      const targetIds = ids(to);
      const values = Object.values(suggestion.map);
      const label = `${from} -> ${to}`;
      assert.equal(new Set(values).size, values.length, `${label}: duplicate target`);
      for (const [key, value] of Object.entries(suggestion.map)) {
        assert.ok(sourceIds.includes(key), `${label}: unknown source ${key}`);
        assert.ok(targetIds.includes(value), `${label}: unknown target ${value}`);
        const a = jointAlias(rigs.get(from).find((j) => j.id === key));
        const b = jointAlias(rigs.get(to).find((j) => j.id === value));
        assert.equal(a.side, b.side, `${label}: crossed ${key} -> ${value}`);
      }
      for (const value of values) {
        assert.ok(!suggestion.unmatched.includes(value), `${label}: target left in source set`);
      }
      assert.equal(
        suggestion.unmatched.length + Object.keys(suggestion.map).length,
        sourceIds.length,
        `${label}: every source is either mapped or reported`,
      );
    }
  }
});

test("a differently named id falls back to the display name", () => {
  // Imported projects often keep display names and rename ids; the score here
  // is the name tier, which runs before the role tier.
  const suggestion = suggestJointMap(
    [{ id: "wing.left", name: "Left Wing" }],
    [
      { id: "body", name: "Body", parent: null },
      { id: "left_wing", name: "Left Wing", parent: "body" },
    ],
  );
  assert.deepEqual(suggestion.map, { "wing.left": "left_wing" });
  assert.equal(BASIS(suggestion, "wing.left"), "name");
});

test("names normalise and roles carry their side", () => {
  assert.deepEqual(jointTokens("Upper arm.L"), ["upper", "arm", "l"]);
  assert.equal(normalizeJointName("Left Wing"), "leftwing");
  assert.equal(normalizeJointName("left_wing"), "leftwing");
  assert.equal(normalizeJointName("LeftWing"), "leftwing");
  assert.deepEqual(jointAlias({ id: "left_upper_leg", name: "LeftUpperLeg" }), {
    role: "thigh",
    side: "left",
    rank: 0,
  });
  assert.deepEqual(jointAlias({ id: "upper_arm.R", name: "Upper arm.R" }), {
    role: "upperarm",
    side: "right",
    rank: 0,
  });
  assert.deepEqual(jointAlias({ id: "left_wing", name: "Left Wing" }), {
    role: "wing",
    side: "left",
    rank: 0,
  });
  assert.deepEqual(jointAlias({ id: "antenna", name: "Antenna" }), {
    role: "unknown",
    side: null,
    rank: 0,
  });
  assert.equal(oppositeSide("left"), "right");
  assert.equal(oppositeSide("right"), "left");
  assert.equal(oppositeSide(null), null);
});
