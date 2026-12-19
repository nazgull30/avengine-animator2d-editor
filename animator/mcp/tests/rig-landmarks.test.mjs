// Acceptance data for turning landmark anchors into an editable skeleton.
//
// Each fixture pairs the shipped `build_skeleton` annotation with the result a
// caller expects: a parent-first hierarchy, pivots on the landmarks, exact link
// lengths, slot bindings and an optional two-bone inverse kinematic chain. The
// checks below are independent of the rig code: every pivot and length is
// re-derived from the landmark coordinates by hand, and only then is the
// annotation replayed through `patchTargets` to prove the shipped operation
// agrees.
//
// The asymmetric and locked fixtures are expectation data for paths that do not
// exist yet. A missing limb must be accepted as normal input, and a locked
// manual correction must survive a rerun; the fixture notes under
// `tests/fixtures/rig-from-landmarks/README.md` name the contracts those need.
//
// Run with: node --test animator/mcp/tests/rig-landmarks.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { patchTargets } from "../targets.mjs";

const REPO = new URL("../../../", import.meta.url);
const FIXTURES = new URL("./fixtures/rig-from-landmarks/", import.meta.url);
const read = (url) => JSON.parse(readFileSync(url, "utf8"));
const fixture = (name) => read(new URL(name, FIXTURES));
const baseDocument = () => read(new URL("animator/crates/schema/tests/fixtures/rig_v2.json", REPO));

const SYMMETRIC = "symmetric-humanoid.json";
const ASYMMETRIC = "asymmetric-missing-limb.json";
const LOCKED = "locked-rerun.json";

const IDENTITY = Object.freeze({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });

/** Compose a parent rest world with one local rest transform. */
function compose(parent, local) {
  const cos = Math.cos(local.rotation_rad);
  const sin = Math.sin(local.rotation_rad);
  const a = cos * local.scale.x;
  const b = sin * local.scale.x;
  const c = -sin * local.scale.y;
  const d = cos * local.scale.y;
  const { x, y } = local.translation;
  return {
    a: parent.a * a + parent.b * c,
    b: parent.a * b + parent.b * d,
    c: parent.c * a + parent.d * c,
    d: parent.c * b + parent.d * d,
    e: parent.a * x + parent.b * y + parent.e,
    f: parent.c * x + parent.d * y + parent.f,
  };
}

/** Rest world of every node in a document, keyed by node id. */
function restWorlds(document) {
  const nodes = new Map(document.skeleton.nodes.map((node) => [node.id, node]));
  const worlds = new Map();
  const world = (id, seen = new Set()) => {
    if (worlds.has(id)) return worlds.get(id);
    const node = nodes.get(id);
    assert.ok(node, `unknown base node ${id}`);
    assert.ok(!seen.has(id), `base cycle at ${id}`);
    seen.add(id);
    const value =
      node.parent === null || node.parent === undefined
        ? compose(IDENTITY, node.rest)
        : compose(world(node.parent, seen), node.rest);
    worlds.set(id, value);
    return value;
  };
  for (const id of nodes.keys()) world(id);
  return worlds;
}

const isIdentityLinear = (world) =>
  world.a === 1 && world.b === 0 && world.c === 0 && world.d === 1;

const annotationOf = (data) => ({ op: "build_skeleton", anchors: data.anchors, links: data.links });

/** Parent link of every anchor, as the fixture declares it. */
const parentMap = (data) => new Map(data.links.map((link) => [link.child, link.parent]));

/**
 * Document-space origin of every anchor, plus the base nodes they may hang from.
 *
 * The fixtures keep every generated parent at rotation 0 and scale 1, so a
 * child's local rest translation is exactly the landmark offset. `assertLinear`
 * guards that assumption instead of silently dividing by an unknown matrix.
 */
function originsOf(data, worlds) {
  const origins = new Map();
  for (const id of worlds.keys()) origins.set(id, { x: worlds.get(id).e, y: worlds.get(id).f });
  for (const anchor of data.anchors) origins.set(anchor.id, { x: anchor.x, y: anchor.y });
  return origins;
}

/** Local rest translation a run must compile for one anchor. */
function localOf(data, id, origins) {
  const parent = parentMap(data).get(id);
  assert.ok(parent !== undefined, `anchor ${id} has no parent link`);
  const origin = origins.get(parent);
  assert.ok(origin !== undefined, `anchor ${id} names unknown parent ${parent}`);
  const anchor = data.anchors.find((entry) => entry.id === id);
  return { x: anchor.x - origin.x, y: anchor.y - origin.y };
}

test("every fixture uses the closed anchor and link protocol over one root", () => {
  for (const name of [SYMMETRIC, ASYMMETRIC]) {
    const data = fixture(name);
    assert.deepEqual(Object.keys(data).sort(), [
      "anchors",
      "base",
      "expected",
      "links",
      "name",
      "notes",
      "schema",
    ]);
    assert.equal(data.schema, "landmark-rig-fixture/1");
    assert.equal(data.base, "animator/crates/schema/tests/fixtures/rig_v2.json");
    assert.ok(data.notes.length >= 1, `${name} explains itself`);

    const base = baseDocument();
    const baseIds = new Set(base.skeleton.nodes.map((node) => node.id));
    const worlds = restWorlds(base);
    const ids = new Set();
    for (const anchor of data.anchors) {
      assert.deepEqual(Object.keys(anchor).sort(), ["id", "x", "y"], `${name} ${anchor.id}`);
      assert.match(anchor.id, /^[a-z0-9_]+$/);
      assert.ok(!baseIds.has(anchor.id), `${name} reuses base node id ${anchor.id}`);
      assert.ok(!ids.has(anchor.id), `${name} declares ${anchor.id} twice`);
      ids.add(anchor.id);
      assert.ok(Number.isInteger(anchor.x) && Number.isInteger(anchor.y), `${name} ${anchor.id} is integral`);
    }

    const parents = parentMap(data);
    assert.equal(data.links.length, data.anchors.length, `${name} links every anchor exactly once`);
    for (const link of data.links) {
      assert.deepEqual(Object.keys(link).sort(), ["child", "parent"]);
      assert.ok(ids.has(link.child), `${name} link child ${link.child} is an anchor`);
      assert.ok(
        ids.has(link.parent) || baseIds.has(link.parent),
        `${name} link parent ${link.parent} is an anchor or base node`,
      );
      assert.notEqual(link.parent, link.child);
    }
    for (const id of ids) {
      const seen = new Set([id]);
      let cursor = parents.get(id);
      while (cursor !== undefined && ids.has(cursor)) {
        assert.ok(!seen.has(cursor), `${name} cycle at ${id}`);
        seen.add(cursor);
        cursor = parents.get(cursor);
      }
    }
    const newRoots = [...ids].filter((id) => !parents.has(id));
    const baseRoots = [...worlds.keys()].filter((id) => {
      const node = base.skeleton.nodes.find((entry) => entry.id === id);
      return node.parent === null;
    });
    assert.equal(newRoots.length + baseRoots.length, 1, `${name} joins exactly one skeleton root`);
    for (const parent of parents.values()) {
      if (ids.has(parent)) continue;
      assert.ok(isIdentityLinear(worlds.get(parent)), `${name} parent ${parent} keeps an identity linear part`);
    }
  }
});

test("the expected hierarchy is parent first and covers every landmark", () => {
  for (const name of [SYMMETRIC, ASYMMETRIC]) {
    const data = fixture(name);
    const ids = data.anchors.map((anchor) => anchor.id);
    const expected = data.expected;
    assert.deepEqual([...expected.create_order].sort(), [...ids].sort(), `${name} orders every anchor`);
    assert.deepEqual(Object.keys(expected.parents).sort(), [...ids].sort(), `${name} parents every anchor`);
    assert.deepEqual(Object.keys(expected.pivots).sort(), [...ids].sort(), `${name} pivots every anchor`);
    assert.deepEqual(Object.keys(expected.lengths).sort(), [...ids].sort(), `${name} measures every anchor`);
    assert.equal(new Set(expected.create_order).size, expected.create_order.length);
    const order = new Map(expected.create_order.map((id, index) => [id, index]));
    for (const id of expected.create_order) {
      const parent = expected.parents[id];
      assert.equal(parent, parentMap(data).get(id), `${name} ${id} keeps its declared parent`);
      if (ids.includes(parent)) {
        assert.ok(order.get(parent) < order.get(id), `${name} emits ${parent} before ${id}`);
      }
    }
  }
});

test("pivots sit on the landmarks and lengths are the exact link distances", () => {
  for (const name of [SYMMETRIC, ASYMMETRIC]) {
    const data = fixture(name);
    const worlds = restWorlds(baseDocument());
    const origins = originsOf(data, worlds);
    const expected = data.expected;
    for (const anchor of data.anchors) {
      const id = anchor.id;
      assert.deepEqual(expected.pivots[id], { x: anchor.x, y: anchor.y }, `${name} ${id} pivot`);
      const local = localOf(data, id, origins);
      const distance = Math.hypot(local.x, local.y);
      assert.equal(expected.lengths[id], distance, `${name} ${id} length`);
      assert.ok(Number.isInteger(expected.lengths[id]), `${name} ${id} length stays exact`);
      assert.ok(expected.lengths[id] > 0, `${name} ${id} binds a positive link`);
      const parentWorld = worlds.get(expected.parents[id]);
      if (parentWorld) {
        assert.ok(isIdentityLinear(parentWorld), `${name} ${id} parent ${expected.parents[id]} keeps a pure offset`);
      }
    }
  }
});

test("slot bindings name slots the base owns and bones the run creates", () => {
  for (const name of [SYMMETRIC, ASYMMETRIC]) {
    const data = fixture(name);
    const base = baseDocument();
    const baseSlots = new Set(base.slots.map((slot) => slot.id));
    const bones = new Set([...base.skeleton.nodes.map((node) => node.id), ...data.expected.create_order]);
    const bound = new Set();
    for (const binding of data.expected.slots) {
      assert.deepEqual(Object.keys(binding).sort(), ["bone", "slot"]);
      assert.ok(baseSlots.has(binding.slot), `${name} binds existing slot ${binding.slot}`);
      assert.ok(bones.has(binding.bone), `${name} binds ${binding.slot} to a known bone`);
      assert.ok(data.expected.create_order.includes(binding.bone), `${name} ${binding.slot} lands on generated geometry`);
      assert.ok(!bound.has(binding.slot), `${name} binds ${binding.slot} once`);
      bound.add(binding.slot);
    }
    assert.ok(bound.size >= 1, `${name} binds at least one artwork slot`);
  }
});

test("optional inverse kinematics names contiguous generated chains and a live target", () => {
  const base = baseDocument();
  const baseIds = new Set(base.skeleton.nodes.map((node) => node.id));
  for (const name of [SYMMETRIC, ASYMMETRIC]) {
    const data = fixture(name);
    const expected = data.expected;
    const created = new Set(expected.create_order);
    const ids = new Set();
    for (const constraint of expected.constraints) {
      assert.deepEqual(Object.keys(constraint).sort(), ["blend", "enabled", "id", "kind", "name"]);
      assert.ok(!ids.has(constraint.id), `${name} repeats constraint ${constraint.id}`);
      ids.add(constraint.id);
      assert.ok(constraint.enabled === true);
      assert.ok(constraint.blend >= 0 && constraint.blend <= 1, `${name} ${constraint.id} blend`);
      const kind = constraint.kind;
      assert.equal(kind.kind, "two_bone_ik");
      assert.deepEqual(
        Object.keys(kind).sort(),
        ["kind", "mid", "pole", "root", "target", "tip"],
        `${name} ${constraint.id} stays inside the schema shape`,
      );
      assert.ok(created.has(kind.root) && created.has(kind.mid) && created.has(kind.tip), `${name} ${constraint.id} chain is generated`);
      assert.equal(expected.parents[kind.mid], kind.root, `${name} ${constraint.id} root precedes mid`);
      assert.equal(expected.parents[kind.tip], kind.mid, `${name} ${constraint.id} mid precedes tip`);
      assert.ok(baseIds.has(kind.target), `${name} ${constraint.id} aims at an existing node`);
      if (kind.pole !== null) {
        assert.ok(Number.isFinite(kind.pole.x) && Number.isFinite(kind.pole.y));
      }
    }
    for (const dropped of expected.dropped_constraints) {
      assert.equal(dropped.kind.kind, "two_bone_ik");
      for (const id of [dropped.kind.root, dropped.kind.mid, dropped.kind.tip]) {
        assert.ok(!created.has(id), `${name} drops ${dropped.id} instead of creating ${id}`);
      }
    }
    for (const id of expected.absent) {
      assert.ok(!created.has(id), `${name} never creates absent ${id}`);
      assert.ok(!(id in expected.pivots), `${name} gives absent ${id} no pivot`);
      assert.ok(!(id in expected.lengths), `${name} gives absent ${id} no length`);
    }
  }
});

test("a missing limb drops only its own landmarks and inverse kinematics", () => {
  const symmetric = fixture(SYMMETRIC);
  const asymmetric = fixture(ASYMMETRIC);
  const absent = new Set(asymmetric.expected.absent);
  assert.equal(absent.size, 3, "one arm at the shoulder, elbow and wrist is missing");
  assert.equal(symmetric.anchors.length - asymmetric.anchors.length, absent.size);
  for (const id of absent) {
    assert.ok(symmetric.expected.create_order.includes(id), `the symmetric rig had ${id}`);
    assert.ok(!asymmetric.anchors.some((anchor) => anchor.id === id));
    assert.ok(!asymmetric.links.some((link) => link.child === id || link.parent === id));
  }
  assert.deepEqual(
    [...asymmetric.expected.create_order].sort(),
    symmetric.expected.create_order.filter((id) => !absent.has(id)).sort(),
    "every surviving bone is still generated",
  );
  for (const id of asymmetric.expected.create_order) {
    assert.deepEqual(asymmetric.expected.parents[id], symmetric.expected.parents[id], `${id} keeps its parent`);
    assert.deepEqual(asymmetric.expected.pivots[id], symmetric.expected.pivots[id], `${id} keeps its pivot`);
    assert.equal(asymmetric.expected.lengths[id], symmetric.expected.lengths[id], `${id} keeps its length`);
  }
  assert.deepEqual(
    asymmetric.expected.slots,
    symmetric.expected.slots,
    "the surviving left arm keeps the artwork slot",
  );
  assert.equal(asymmetric.expected.constraints.length, 1, "the surviving leg keeps one inverse kinematic chain");
  assert.equal(asymmetric.expected.dropped_constraints.length, 1);
  for (const id of absent) {
    assert.ok(
      !asymmetric.expected.constraints.some((constraint) =>
        [constraint.kind.root, constraint.kind.mid, constraint.kind.tip].includes(id),
      ),
      `${id} is not referenced by a kept chain`,
    );
  }
});

test("a locked manual correction survives the rerun and still solves its child", () => {
  const base = fixture(SYMMETRIC);
  const data = fixture(LOCKED);
  assert.equal(data.based_on, SYMMETRIC);
  assert.deepEqual(Object.keys(data).sort(), [
    "based_on",
    "corrections",
    "expected",
    "name",
    "notes",
    "rerun_anchor_edits",
    "schema",
  ]);
  assert.equal(data.schema, "landmark-rig-fixture/1");

  const origins = originsOf(base, restWorlds(baseDocument()));
  const lockedIds = new Set();
  const corrected = new Map(origins);
  for (const correction of data.corrections) {
    assert.ok(base.expected.create_order.includes(correction.id), `${correction.id} was generated`);
    assert.equal(correction.locked, true);
    lockedIds.add(correction.id);
    const parent = base.expected.parents[correction.id];
    const parentOrigin = origins.get(parent);
    corrected.set(correction.id, correction.pivot);
    assert.deepEqual(
      correction.pivot,
      {
        x: parentOrigin.x + correction.rest.translation.x,
        y: parentOrigin.y + correction.rest.translation.y,
      },
      `${correction.id} pivot follows its corrected rest transform`,
    );
    const anchor = base.anchors.find((entry) => entry.id === correction.id);
    const geometric = Math.hypot(anchor.x - parentOrigin.x, anchor.y - parentOrigin.y);
    assert.equal(base.expected.lengths[correction.id], geometric, "the symmetric run used the landmark distance");
    assert.notEqual(
      correction.rest.translation.x,
      anchor.x - parentOrigin.x,
      `${correction.id} really is a manual correction the rerun may not recompute`,
    );
    assert.equal(correction.length, base.expected.lengths[correction.id], `${correction.id} keeps an authored length`);
  }

  // Rerun the annotation with the edited landmark, keeping locked nodes fixed.
  const rerun = structuredClone(base);
  rerun.anchors = base.anchors.map((anchor) =>
    anchor.id in data.rerun_anchor_edits ? { ...anchor, ...data.rerun_anchor_edits[anchor.id] } : anchor,
  );
  for (const editing of Object.keys(data.rerun_anchor_edits)) {
    assert.notDeepEqual(
      data.rerun_anchor_edits[editing],
      base.expected.pivots[editing],
      `${editing} moved`,
    );
  }
  const rerunOrigins = originsOf(rerun, restWorlds(baseDocument()));
  for (const correction of data.corrections) rerunOrigins.set(correction.id, correction.pivot);
  const state = new Map();
  for (const id of base.expected.create_order) {
    const correction = data.corrections.find((entry) => entry.id === id);
    if (correction) {
      state.set(id, { rest: correction.rest, length: correction.length });
      continue;
    }
    const local = localOf(rerun, id, rerunOrigins);
    state.set(id, {
      rest: { translation: local, rotation_rad: 0.0, scale: { x: 1, y: 1 } },
      length: Math.hypot(local.x, local.y),
    });
  }

  for (const id of data.expected.unchanged) {
    const correction = data.corrections.find((entry) => entry.id === id);
    assert.ok(correction, `${id} is declared as a correction`);
    assert.deepEqual(state.get(id).rest, correction.rest, `${id} keeps its corrected rest`);
    assert.equal(state.get(id).length, correction.length, `${id} keeps its corrected length`);
  }
  for (const [id, expected] of Object.entries(data.expected.recomputed)) {
    assert.ok(!lockedIds.has(id), `${id} is not locked`);
    assert.deepEqual(state.get(id).rest.translation, expected.translation, `${id} follows the locked parent`);
    assert.deepEqual(state.get(id).rest.scale, expected.scale);
    assert.equal(state.get(id).rest.rotation_rad, expected.rotation_rad);
    assert.equal(state.get(id).length, expected.length);
  }
  const untouched = base.expected.create_order.filter(
    (id) => !lockedIds.has(id) && !(id in data.expected.recomputed),
  );
  for (const id of untouched) {
    assert.equal(
      state.get(id).length,
      base.expected.lengths[id],
      `${id} keeps the symmetric length through the rerun`,
    );
  }
});

test("the shipped annotation compiles to the expected hierarchy, pivots and lengths", () => {
  for (const name of [SYMMETRIC, ASYMMETRIC]) {
    const data = fixture(name);
    const base = baseDocument();
    const original = structuredClone(base);
    const origins = originsOf(data, restWorlds(base));
    const result = patchTargets(base, [annotationOf(data)]);
    assert.deepEqual(base, original, `${name} compilation never mutates the document`);
    assert.equal(result.applied.length, 1);
    assert.equal(result.applied[0].op, "build_skeleton");
    assert.deepEqual(result.applied[0].created, data.expected.create_order, `${name} creation order`);

    const before = new Set(original.skeleton.nodes.map((node) => node.id));
    const nodes = new Map(result.document.skeleton.nodes.map((node) => [node.id, node]));
    for (const id of data.expected.create_order) {
      const node = nodes.get(id);
      assert.ok(node, `${name} creates ${id}`);
      assert.equal(node.name, id, `${name} names ${id} after its anchor`);
      assert.equal(node.parent, data.expected.parents[id], `${name} ${id} parent`);
      assert.deepEqual(
        node.rest.translation,
        localOf(data, id, origins),
        `${name} ${id} pivot offset`,
      );
      assert.equal(node.rest.rotation_rad, 0, `${name} ${id} keeps the shipped zero rotation`);
      assert.deepEqual(node.rest.scale, { x: 1, y: 1 }, `${name} ${id} keeps a unit scale`);
      assert.deepEqual(node.local, node.rest, `${name} ${id} starts at its rest pose`);
      assert.equal(node.length, data.expected.lengths[id], `${name} ${id} length`);
    }
    assert.deepEqual(
      result.document.skeleton.nodes.filter((node) => !before.has(node.id)).map((node) => node.id),
      data.expected.create_order,
      `${name} appends exactly the new bones`,
    );
  }
});
