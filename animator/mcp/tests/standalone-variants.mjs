// Two-proposal comparison checks for `animator_apply { variants, sample }`.
//
// Each test runs against the committed WebAssembly package through
// `createStandalone()`, so the assertions cover the envelopes a client receives.
// Covered: both proposals applied to independent copies of the same original
// animation and compared by sampled pose at the requested times, the sampled
// three-way values, world propagation to children that kept their own locals, a
// node filter, identical proposals agreeing everywhere, a stale revision, an
// invalid second batch and an unparsable second batch carrying their own store
// error and variant index, argument validation, and the document, revision,
// undo, redo and checkpoints staying put on success and on every refusal. The
// last test pins the pure comparison bounds.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { createStandalone } from "../standalone.mjs";
import { compareVariantSamples, VARIANT_LIMITS } from "../preview.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const orbitRon = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");

const envelope = (result) => JSON.parse(result.content[0].text);

const keyframe = (node, time, value) => ({
  type: "set_keyframe",
  clip: "wave",
  node,
  channel: "rotation",
  time_s: time,
  value,
  interpolation: { mode: "linear" },
});

/// The original animation, its revision and its history, as a client sees them.
async function stateOf(tools) {
  const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
  assert.equal(snapshot.ok, true);
  const checkpoints = envelope(await tools.call("animator_checkpoint", { operation: "list" }));
  return { document: snapshot.document, revision: snapshot.revision, checkpoints };
}

async function openOrbit(tools) {
  const opened = envelope(await tools.call("animator_open", { content: orbitRon }));
  assert.equal(opened.ok, true);
  assert.equal(opened.revision, 0);
}

const SAMPLE = Object.freeze({ skin: "orbit", clip: "wave", times_s: [0, 0.25, 0.5] });

describe("standalone variant comparison", () => {
  let tools;
  before(async () => {
    tools = await createStandalone();
  });
  after(async () => {
    await tools.close();
  });

  test("two proposals are compared at the requested times without writing", async () => {
    await openOrbit(tools);
    const saved = envelope(await tools.call("animator_checkpoint", { operation: "save", name: "pre" }));
    assert.equal(saved.ok, true);
    const before = await stateOf(tools);

    const first = [keyframe("pelvis", 0.25, 0.4)];
    const second = [keyframe("pelvis", 0.25, 0.9)];
    const request = {
      base_revision: 0,
      preview: true,
      variants: [first, second],
      sample: { ...SAMPLE, nodes: ["pelvis", "chest"] },
    };
    const result = await tools.call("animator_apply", request);
    assert.equal(result.isError, false);
    const compared = envelope(result);

    assert.equal(compared.ok, true);
    assert.equal(compared.preview, true);
    // The live revision is unchanged and both proposals would land on revision 1.
    assert.equal(compared.revision, 0);
    assert.deepEqual(
      compared.variants.map((variant) => [variant.index, variant.next_revision, variant.change_count]),
      [
        [0, 1, 1],
        [1, 1, 1],
      ],
    );
    for (const variant of compared.variants) {
      assert.equal(variant.truncated, false);
      assert.deepEqual(variant.changed_node_ids, ["pelvis"]);
      assert.deepEqual(variant.clips, [
        {
          clip: "wave",
          first_time_s: 0.25,
          last_time_s: 0.25,
          change_count: 1,
          channels: ["transform:rotation"],
          node_ids: ["pelvis"],
          detail: [0],
        },
      ]);
    }

    // Only the edited time differs, and every emitted value is a real sample.
    assert.deepEqual(
      compared.sample.times.map((time) => [time.time_s, time.difference_count]),
      [
        [0, 0],
        [0.25, 1],
        [0.5, 0],
      ],
    );
    const edited = compared.sample.times[1];
    assert.equal(edited.truncated, false);
    assert.deepEqual(edited.slots, []);
    const pelvis = edited.nodes.find((node) => node.node === "pelvis");
    assert.equal(pelvis.world_changed, true);
    assert.deepEqual(
      pelvis.fields.map((field) => [field.field, field.first, field.second]),
      [["rotation_rad", 0.4, 0.9]],
    );
    assert.notEqual(pelvis.fields[0].original, 0.4);
    assert.notEqual(pelvis.fields[0].original, 0.9);
    // The chest kept its own local channel and only its world moved.
    assert.deepEqual(edited.nodes.find((node) => node.node === "chest"), {
      node: "chest",
      world_changed: true,
      fields: [],
    });
    assert.deepEqual(compared.sample.times[0].nodes, []);
    assert.deepEqual(compared.sample.times[0].slots, []);
    assert.equal(compared.sample.skin, "orbit");
    assert.equal(compared.sample.clip, "wave");
    assert.deepEqual(compared.sample.times_s, [0, 0.25, 0.5]);

    // Nothing was written, and repeating the request cannot drift.
    assert.deepEqual(await stateOf(tools), before);
    assert.equal((await tools.call("animator_apply", request)).content[0].text, result.content[0].text);
    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 0 })), {
      ok: false,
      revision: 0,
      error: { code: "invalid_argument", message: "nothing to undo" },
    });
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 0 })), {
      ok: false,
      revision: 0,
      error: { code: "invalid_argument", message: "nothing to redo" },
    });
  });

  test("identical proposals agree at every requested time", async () => {
    await openOrbit(tools);
    const commands = [keyframe("upper_arm.L", 0.25, 0.5), keyframe("forearm.L", 0.5, -0.5)];
    const compared = envelope(
      await tools.call("animator_apply", {
        base_revision: 0,
        preview: true,
        variants: [commands, commands],
        sample: { ...SAMPLE, times_s: [0, 0.25, 0.5, 1] },
      }),
    );
    assert.equal(compared.ok, true);
    assert.equal(compared.sample.difference_count, 0);
    assert.equal(compared.sample.truncated, false);
    assert.deepEqual(
      compared.sample.times.map((time) => [time.time_s, time.difference_count, time.nodes, time.slots]),
      [
        [0, 0, [], []],
        [0.25, 0, [], []],
        [0.5, 0, [], []],
        [1, 0, [], []],
      ],
    );
    // Both sides still report the diff a commit would make.
    assert.deepEqual(
      compared.variants.map((variant) => variant.change_count),
      [compared.variants[0].change_count, compared.variants[0].change_count],
    );
    assert.ok(compared.variants[0].change_count > 0);
    // The comparison reports agreement, not distance from the original: the
    // diff summary above is where a proposal's own change is counted.
    assert.equal(compared.sample.difference_count, 0);
  });

  test("a staged redo survives a comparison and the comparison never commits", async () => {
    await openOrbit(tools);
    assert.deepEqual(
      envelope(await tools.call("animator_apply", { base_revision: 0, command: keyframe("chest", 0.5, 0.1) })),
      { ok: true, revision: 1 },
    );
    const committed = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(committed.revision, 1);
    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 1 })), { ok: true, revision: 2 });
    const undone = await stateOf(tools);
    assert.equal(undone.revision, 2);

    const request = {
      base_revision: 2,
      preview: true,
      variants: [[keyframe("head", 0.25, 0.2)], [keyframe("head", 0.25, 0.3)]],
      sample: { ...SAMPLE, times_s: [0.25] },
    };
    for (let round = 0; round < 3; round += 1) {
      const preview = envelope(await tools.call("animator_apply", request));
      assert.equal(preview.ok, true);
      assert.equal(preview.revision, 2);
      assert.ok(preview.sample.difference_count > 0);
    }
    assert.deepEqual(await stateOf(tools), undone);

    // The staged redo still applies and restores the committed document.
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 2 })), { ok: true, revision: 3 });
    const restored = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(restored.document, committed.document);
    assert.equal(restored.revision >= committed.revision, true);
  });

  test("a stale revision and an invalid or unparsable second batch write nothing", async () => {
    await openOrbit(tools);
    const before = await stateOf(tools);
    const request = {
      base_revision: 0,
      preview: true,
      variants: [[keyframe("pelvis", 0.25, 0.4)], [keyframe("pelvis", 0.25, 0.9)]],
      sample: SAMPLE,
    };

    // A stale comparison is byte-identical to the stale commit it stands in for.
    const stale = await tools.call("animator_apply", { ...request, base_revision: 7 });
    const staleCommit = await tools.call("animator_apply", {
      base_revision: 7,
      command: keyframe("pelvis", 0.25, 0.4),
    });
    assert.equal(stale.isError, true);
    assert.equal(stale.content[0].text, staleCommit.content[0].text);
    assert.deepEqual(envelope(stale).error, {
      code: "stale_revision",
      message: "base_revision 7 does not match current revision 0",
      expected: 7,
      actual: 0,
    });

    // A refusal from the second proposal carries that store's own error body.
    const refused = await tools.call("animator_apply", {
      ...request,
      variants: [
        [keyframe("pelvis", 0.25, 0.4)],
        [{ type: "remove_keyframe", clip: "wave", node: "forearm.R", channel: "rotation", time_s: 9.99 }],
      ],
    });
    assert.equal(refused.isError, true);
    assert.deepEqual(envelope(refused), {
      ok: false,
      revision: 0,
      variant: 1,
      error: { code: "unknown_id", message: "unknown rotation keyframe at time 9.99" },
    });

    // An unparsable command is refused before any copy runs, naming its place.
    const unparsable = await tools.call("animator_apply", {
      ...request,
      variants: [[keyframe("pelvis", 0.25, 0.4)], [{ type: "not_a_command" }]],
    });
    assert.equal(unparsable.isError, true);
    const unparsableBody = envelope(unparsable);
    assert.equal(unparsableBody.error.code, "parse_error");
    assert.match(unparsableBody.error.message, /variants\[1\]\.commands\[0\]/);
    assert.match(unparsableBody.error.message, /not_a_command/);

    assert.deepEqual(await stateOf(tools), before);
  });

  test("variant arguments are validated before anything is applied", async () => {
    await openOrbit(tools);
    const before = await stateOf(tools);
    const first = [keyframe("pelvis", 0.25, 0.4)];
    const call = (args) => tools.call("animator_apply", { base_revision: 0, ...args });

    const cases = [
      [{ variants: [first, first], sample: SAMPLE }, "invalid_argument", "variants requires preview: true"],
      [{ preview: true, variants: [first, first] }, "invalid_argument", "variants requires a sample request"],
      [
        { preview: true, variants: [first, first], commands: first, sample: SAMPLE },
        "invalid_argument",
        "provide either command, commands or variants, not both",
      ],
      [{ preview: true, sample: SAMPLE }, "invalid_argument", "sample is only valid with variants"],
      [
        { preview: true, variants: [first], sample: SAMPLE },
        "parse_error",
        "invalid length 1, expected a sequence of two batches",
      ],
      [
        { preview: true, variants: [first, []], sample: SAMPLE },
        "parse_error",
        "a variant batch needs at least one command",
      ],
      [
        { preview: true, variants: [first, first], sample: { ...SAMPLE, times_s: [] } },
        "parse_error",
        "times_s must not be empty",
      ],
      [
        {
          preview: true,
          variants: [first, first],
          sample: { ...SAMPLE, times_s: Array.from({ length: VARIANT_LIMITS.max_times + 1 }, (_, index) => index) },
        },
        "parse_error",
        `times_s must have at most ${VARIANT_LIMITS.max_times} entries`,
      ],
      [
        { preview: true, variants: [first, first], sample: { ...SAMPLE, times_s: [0.5, "0.25"] } },
        "parse_error",
        "expected f64",
      ],
      [{ preview: true, variants: [first, first], sample: { skin: "orbit" } }, "parse_error", "missing field `times_s`"],
      [
        { preview: true, variants: [first, first], sample: { ...SAMPLE, extra: 1 } },
        "parse_error",
        "unknown field `extra`",
      ],
      [{ preview: true, variants: "one", sample: SAMPLE }, "parse_error", "expected a sequence"],
    ];
    for (const [args, code, expected] of cases) {
      const result = await call(args);
      assert.equal(result.isError, true, JSON.stringify(args));
      const body = envelope(result);
      assert.equal(body.ok, false);
      assert.equal(body.error.code, code, JSON.stringify(body));
      assert.ok(
        body.error.message.includes(expected),
        `${body.error.message} should mention ${expected}`,
      );
    }

    // An unknown node filter is the same `unknown_id` failure `animator_sample` gives.
    const unknown = await call({ preview: true, variants: [first, first], sample: { ...SAMPLE, nodes: ["nope"] } });
    assert.equal(unknown.isError, true);
    assert.deepEqual(envelope(unknown), {
      ok: false,
      revision: 0,
      error: { code: "unknown_id", message: "unknown node nope" },
    });

    assert.deepEqual(await stateOf(tools), before);
  });

  test("the sampled comparison keeps its own bounds", () => {
    const node = (id, rotation) => ({
      id,
      local: { rotation_rad: rotation, scale: { x: 1, y: 1 }, translation: { x: 0, y: 0 } },
      world: { m11: 1, m12: 0, m21: 0, m22: 1, tx: 0, ty: 0 },
    });
    const ids = Array.from({ length: VARIANT_LIMITS.max_nodes + 4 }, (_, index) => `node_${index}`);
    const sample = (rotation) => ({ time_s: 0, nodes: ids.map((id) => node(id, rotation)), slots: [] });

    // Every node differs, so the node bound alone truncates the time entry.
    const everywhere = compareVariantSamples([sample(0)], [sample(1)], [sample(2)]);
    assert.equal(everywhere.truncated, true);
    assert.deepEqual(
      everywhere.times[0].nodes.map((entry) => entry.node),
      ids.slice(0, VARIANT_LIMITS.max_nodes),
    );
    assert.equal(everywhere.times[0].difference_count, VARIANT_LIMITS.max_nodes);
    assert.equal(everywhere.difference_count, VARIANT_LIMITS.max_nodes);

    // The field bound cuts the emitted fields while the count keeps counting.
    const capped = compareVariantSamples([sample(0)], [sample(1)], [sample(2)], {
      max_field_differences: 5,
    });
    assert.equal(capped.truncated, true);
    assert.equal(capped.times[0].nodes.length, 5);
    assert.equal(capped.times[0].difference_count, VARIANT_LIMITS.max_nodes);
    assert.equal(capped.times[0].nodes[0].fields.length, 1);
    assert.equal(capped.times[0].nodes[0].fields[0].original, 0);

    // Identical samples cost nothing and are not reported as truncated.
    const few = ids.slice(0, 4);
    const small = { time_s: 0, nodes: few.map((id) => node(id, 0.5)), slots: [] };
    assert.deepEqual(compareVariantSamples([small], [small], [small]), {
      times: [{ time_s: 0, difference_count: 0, truncated: false, nodes: [], slots: [] }],
      difference_count: 0,
      truncated: false,
    });
  });
});
