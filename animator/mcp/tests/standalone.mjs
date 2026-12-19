// Behaviour checks for the standalone Node tool surface.
//
// The factory is exercised directly: no browser, no launcher, no server, no
// ports. Each test owns its own surface and asserts on the rendered MCP
// `CallToolResult` text, so envelope shape and revision behaviour are checked
// exactly as a client receives them.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { createStandalone, STANDALONE_TOOL_NAMES } from "../standalone.mjs";
import { diffDocuments, PREVIEW_LIMITS } from "../preview.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const orbitRon = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");
const orbitJson = await readFile(join(repoRoot, "animator/editor/demo/orbit.json"), "utf8");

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

const openOrbit = (tools) => tools.call("animator_open", { content: orbitRon });

describe("standalone surface", () => {
  let tools;
  before(async () => {
    tools = await createStandalone();
  });
  after(async () => {
    await tools.close();
  });

  test("advertises the standalone tool names in server order", () => {
    assert.deepEqual(STANDALONE_TOOL_NAMES, [
      "animator_open",
      "animator_inspect",
      "animator_apply",
      "animator_undo",
      "animator_redo",
      "animator_sample",
      "animator_analyze",
      "animator_export",
      "animator_generate",
      "animator_variants",
    ]);
  });

  test("every tool reports not_loaded before a document is opened", async () => {
    for (const name of STANDALONE_TOOL_NAMES) {
      if (name === "animator_open") continue;
      const result = await tools.call(name, { base_revision: 0 });
      assert.equal(result.isError, true, name);
      assert.equal(result.content[0].type, "text");
      const body = envelope(result);
      assert.deepEqual(body, {
        ok: false,
        revision: 0,
        error: { code: "not_loaded", message: "no document is loaded" },
      }, name);
    }
  });

  test("an unknown tool name fails without touching the store", async () => {
    const result = await tools.call("animator_preview", {});
    assert.equal(result.isError, true);
    assert.match(envelope(result).error.message, /unknown tool animator_preview/);
  });

  test("opens RON and JSON content and reports the summary", async () => {
    const ron = envelope(await openOrbit(tools));
    assert.equal(ron.ok, true);
    assert.deepEqual(Object.keys(ron), ["format", "ok", "revision", "summary"]);
    assert.equal(ron.format, "ron");
    assert.equal(ron.revision, 0);
    assert.equal(ron.summary.name, "Orbit");
    assert.equal(ron.summary.schema_version, 2);
    assert.equal(ron.summary.node_count, 14);
    assert.equal(ron.summary.clip_count, 2);
    assert.deepEqual(ron.summary.clip_ids, ["wave", "clip-e0b08d383cd261bab5f937e19870dcb5"]);
    assert.equal(ron.summary.node_ids[0], "root");

    const json = envelope(await tools.call("animator_open", { content: orbitJson }));
    assert.equal(json.format, "json");
    assert.equal(json.revision, 0);
    assert.equal(json.summary.node_count, 12);
  });

  test("rejects argument, content and document errors with parse envelopes", async () => {
    const cases = [
      [{}, /parse arguments: missing field `content`/],
      [{ content: 1 }, /parse arguments: invalid type: integer `1`, expected a string/],
      [{ content: "a", extra: true }, /parse arguments: unknown field `extra`, expected `content`/],
      [{ content: "   " }, /JSON parse error: document content is empty/],
      [{ content: "nope" }, /RON parse error:/],
      [{ content: orbitJson.replace(/"schema_version":\s*\d+/, '"schema_version": 10') }, /UnsupportedVersion/],
    ];
    for (const [args, pattern] of cases) {
      const result = await tools.call("animator_open", args);
      assert.equal(result.isError, true, JSON.stringify(args));
      const body = envelope(result);
      assert.equal(body.ok, false);
      assert.equal(body.error.code === "parse_error" || body.error.code === "unsupported_schema_version", true);
      assert.match(body.error.message, pattern);
    }
    // A failed open leaves the previously loaded document in place.
    assert.equal(envelope(await tools.call("animator_inspect", {})).revision, 0);
  });

  test("inspect summary and snapshot report the authoritative revision", async () => {
    await openOrbit(tools);
    const summary = envelope(await tools.call("animator_inspect", { mode: "summary" }));
    assert.deepEqual(Object.keys(summary), ["ok", "revision", "summary"]);
    assert.equal(summary.ok, true);
    assert.equal(summary.revision, 0);

    const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(Object.keys(snapshot), ["document", "ok", "revision"]);
    assert.equal(snapshot.document.name, "Orbit");
    assert.equal(snapshot.document.clips.length, 2);

    const defaulted = envelope(await tools.call("animator_inspect", {}));
    assert.deepEqual(defaulted.summary, summary.summary);

    const bad = await tools.call("animator_inspect", { mode: "nope" });
    assert.equal(bad.isError, true);
    assert.match(envelope(bad).error.message, /parse arguments: unknown variant `nope`, expected `summary`, `snapshot`, `order`, `limits`, `symmetry`, `contact_points`, `rig`, `contact_windows` or `landmarks`/);
  });

  test("apply is atomic, revisioned and undoable", async () => {
    await openOrbit(tools);

    const stale = envelope(await tools.call("animator_apply", { base_revision: 1, command: keyframe("upper_arm.L", 0.25, 0.5) }));
    assert.deepEqual(stale, {
      ok: false,
      revision: 0,
      error: {
        code: "stale_revision",
        message: "base_revision 1 does not match current revision 0",
        expected: 1,
        actual: 0,
      },
    });

    const applied = await tools.call("animator_apply", { base_revision: 0, command: keyframe("upper_arm.L", 0.25, 0.5) });
    assert.equal(applied.isError, false);
    assert.equal(applied.content[0].text, '{"ok":true,"revision":1}');

    const batched = await tools.call("animator_apply", {
      base_revision: 1,
      commands: [keyframe("upper_arm.L", 0.5, 0.25), keyframe("forearm.L", 0.5, -0.5)],
    });
    assert.equal(batched.content[0].text, '{"ok":true,"revision":2}');

    // A failing batch leaves the whole document and the revision untouched.
    const before = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    const rolledBack = envelope(
      await tools.call("animator_apply", {
        base_revision: 2,
        commands: [
          keyframe("forearm.R", 0.5, 0.25),
          { type: "remove_keyframe", clip: "wave", node: "forearm.R", channel: "rotation", time_s: 9.99 },
        ],
      }),
    );
    assert.equal(rolledBack.ok, false);
    assert.equal(rolledBack.revision, 2);
    assert.equal(rolledBack.error.code, "unknown_id");
    const afterRollback = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(afterRollback, before);

    assert.equal((await tools.call("animator_undo", { base_revision: 2 })).content[0].text, '{"ok":true,"revision":3}');
    assert.equal((await tools.call("animator_redo", { base_revision: 3 })).content[0].text, '{"ok":true,"revision":4}');
  });

  test("a failed batch keeps the redo stack and a commit is one history step", async () => {
    await openOrbit(tools);
    const snapshot = async () => envelope(await tools.call("animator_inspect", { mode: "snapshot" }));

    // Build a nonempty redo stack: commit one keyframe, then undo it.
    assert.deepEqual(
      envelope(await tools.call("animator_apply", { base_revision: 0, command: keyframe("upper_arm.L", 0.25, 0.5) })),
      { ok: true, revision: 1 },
    );
    const applied = await snapshot();
    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 1 })), { ok: true, revision: 2 });
    const undone = await snapshot();
    assert.notDeepEqual(undone.document, applied.document);

    // Two valid writes followed by a last command that fails.
    const failed = envelope(
      await tools.call("animator_apply", {
        base_revision: 2,
        commands: [
          keyframe("forearm.R", 0.5, 0.25),
          { type: "remove_keyframe", clip: "wave", node: "forearm.R", channel: "rotation", time_s: 9.99 },
        ],
      }),
    );
    assert.deepEqual(failed, {
      ok: false,
      revision: 2,
      error: { code: "unknown_id", message: "unknown rotation keyframe at time 9.99" },
    });
    // Document and revision are unchanged, and the redo entry survived.
    assert.deepEqual(await snapshot(), undone);
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 2 })), { ok: true, revision: 3 });
    const redone = await snapshot();
    assert.deepEqual(redone.document, applied.document);

    // A committed batch is one history step: one undo reverts every command.
    assert.deepEqual(
      envelope(
        await tools.call("animator_apply", {
          base_revision: 3,
          commands: [keyframe("upper_arm.R", 0.5, 0.1), keyframe("forearm.R", 0.5, 0.2)],
        }),
      ),
      { ok: true, revision: 4 },
    );
    const committed = await snapshot();
    assert.notDeepEqual(committed.document, redone.document);
    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 4 })), { ok: true, revision: 5 });
    assert.deepEqual((await snapshot()).document, redone.document);
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 5 })), { ok: true, revision: 6 });
    assert.deepEqual((await snapshot()).document, committed.document);
  });

  test("preview describes the diff a commit would apply and writes nothing", async () => {
    await openOrbit(tools);
    const snapshot = async () => envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    const before = await snapshot();
    const commands = [keyframe("upper_arm.L", 0.25, 0.5), keyframe("forearm.L", 0.5, -0.5)];

    const preview = envelope(await tools.call("animator_apply", { base_revision: 0, commands, preview: true }));
    assert.equal(preview.ok, true);
    assert.equal(preview.preview, true);
    assert.equal(preview.revision, 0);
    assert.equal(preview.next_revision, 1);
    assert.equal(preview.truncated, false);
    assert.equal(preview.change_count, preview.changes.length);
    assert.ok(preview.change_count > 0);
    // The proposal changed nothing: same revision, same document, same history.
    assert.deepEqual(await snapshot(), before);

    // The commit the preview stood in for produces exactly the reported diff.
    assert.deepEqual(
      envelope(await tools.call("animator_apply", { base_revision: 0, commands })),
      { ok: true, revision: 1 },
    );
    const after = await snapshot();
    const actual = diffDocuments(before.document, after.document);
    assert.deepEqual(preview.changes, actual.changes);
    assert.equal(preview.change_count, actual.change_count);

    // A single-command preview is the same surface: the existing key at 0.5
    // changes its value and its interpolation, so two fields are reported.
    const single = envelope(
      await tools.call("animator_apply", { base_revision: 1, command: keyframe("chest", 0.5, 0.1), preview: true }),
    );
    assert.equal(single.ok, true);
    assert.equal(single.revision, 1);
    assert.equal(single.next_revision, 2);
    assert.deepEqual(
      single.changes.map((change) => [change.path, change.change]),
      [
        ["/clips/wave/transform_tracks/chest/rotation/0.5/interpolation/mode", "changed"],
        ["/clips/wave/transform_tracks/chest/rotation/0.5/value", "changed"],
      ],
    );
    assert.deepEqual(await snapshot(), after);

    // Omitting `preview` keeps the legacy write behavior, including its envelope.
    assert.equal(
      (await tools.call("animator_apply", { base_revision: 1, command: keyframe("chest", 0.5, 0.1) })).content[0].text,
      '{"ok":true,"revision":2}',
    );
  });

  test("preview refuses a stale revision and an invalid late command like a commit", async () => {
    await openOrbit(tools);
    const snapshot = async () => envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    const before = await snapshot();
    const command = keyframe("chest", 0.25, 0.1);

    // A stale preview is byte-identical to the stale commit it stands in for.
    const stalePreview = await tools.call("animator_apply", { base_revision: 4, command, preview: true });
    const staleCommit = await tools.call("animator_apply", { base_revision: 4, command });
    assert.equal(stalePreview.isError, true);
    assert.equal(stalePreview.content[0].text, staleCommit.content[0].text);
    assert.deepEqual(envelope(stalePreview), {
      ok: false,
      revision: 0,
      error: {
        code: "stale_revision",
        message: "base_revision 4 does not match current revision 0",
        expected: 4,
        actual: 0,
      },
    });

    // The late invalid command is the store's own error, and nothing is written.
    const late = await tools.call("animator_apply", {
      base_revision: 0,
      preview: true,
      commands: [
        keyframe("forearm.R", 0.5, 0.25),
        { type: "remove_keyframe", clip: "wave", node: "forearm.R", channel: "rotation", time_s: 9.99 },
      ],
    });
    assert.equal(late.isError, true);
    assert.deepEqual(envelope(late), {
      ok: false,
      revision: 0,
      error: { code: "unknown_id", message: "unknown rotation keyframe at time 9.99" },
    });
    assert.deepEqual(await snapshot(), before);

    // An invalid entry is still a parse error at the failing index, not a write.
    const malformed = envelope(
      await tools.call("animator_apply", {
        base_revision: 0,
        preview: true,
        commands: [command, { type: "set_keyframe" }],
      }),
    );
    assert.equal(malformed.error.code, "parse_error");
    assert.match(malformed.error.message, /^parse arguments: commands\[1\] type `set_keyframe`: /);

    const notBoolean = envelope(
      await tools.call("animator_apply", { base_revision: 0, command, preview: "yes" }),
    );
    assert.match(notBoolean.error.message, /parse arguments: invalid type: string "yes", expected a boolean/);
    assert.deepEqual(await snapshot(), before);
  });

  test("a preview leaves a staged redo and the history untouched", async () => {
    await openOrbit(tools);
    const snapshot = async () => envelope(await tools.call("animator_inspect", { mode: "snapshot" }));

    assert.deepEqual(
      envelope(await tools.call("animator_apply", { base_revision: 0, command: keyframe("upper_arm.L", 0.25, 0.5) })),
      { ok: true, revision: 1 },
    );
    const applied = await snapshot();
    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 1 })), { ok: true, revision: 2 });
    const undone = await snapshot();

    // Two proposals while a redo entry is staged.
    for (const commands of [
      [keyframe("forearm.R", 0.5, 0.25)],
      [keyframe("chest", 0.25, 0.1), keyframe("head", 0.5, 0.2)],
    ]) {
      const preview = envelope(await tools.call("animator_apply", { base_revision: 2, commands, preview: true }));
      assert.equal(preview.ok, true);
      assert.equal(preview.revision, 2);
      assert.ok(preview.change_count > 0);
      assert.deepEqual(await snapshot(), undone);
    }

    // The staged redo still applies, to the same document the commit produced.
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 2 })), { ok: true, revision: 3 });
    assert.deepEqual((await snapshot()).document, applied.document);
    // And a preview after the commit still reports the same live revision.
    const after = envelope(await tools.call("animator_apply", { base_revision: 3, command: keyframe("head", 0.5, 0.2), preview: true }));
    assert.equal(after.revision, 3);
    assert.equal(after.next_revision, 4);
  });

  test("preview bounds the change list and addresses array items by key", async () => {
    await openOrbit(tools);
    const commands = Array.from({ length: 40 }, (_, index) =>
      keyframe("chest", 0.01 * (index + 1), 0.01 * (index + 1)),
    );
    const preview = envelope(await tools.call("animator_apply", { base_revision: 0, commands, preview: true }));
    assert.equal(preview.ok, true);
    assert.equal(preview.truncated, true);
    assert.equal(preview.changes.length, PREVIEW_LIMITS.max_changes);
    assert.ok(preview.change_count > PREVIEW_LIMITS.max_changes);
    assert.equal(envelope(await tools.call("animator_inspect", {})).revision, 0);

    // Key alignment keeps a track path stable across an insertion; positional
    // comparison and value truncation are the two other documented shapes.
    const before = { clips: [{ id: "walk", keys: [1, 2] }] };
    const after = { clips: [{ id: "walk", keys: [1, 3] }, { id: "run", keys: [] }] };
    assert.deepEqual(diffDocuments(before, after), {
      changes: [
        { path: "/clips/walk/keys/1", change: "changed", before: "2", after: "3" },
        { path: "/clips/run", change: "added", after: '{"id":"run","keys":[]}' },
      ],
      change_count: 2,
      truncated: false,
    });
    const long = diffDocuments({ name: "a" }, { name: "b".repeat(40) }, { max_value_chars: 12 });
    assert.equal([...long.changes[0].after].length, 12);
    assert.ok(long.changes[0].after.endsWith("..."));
    assert.equal(diffDocuments({ name: "a" }, { name: "a" }).change_count, 0);
    // A bound stops the walk, but the remaining subtree is still compared as one
    // value, so a deep change is reported coarsely instead of vanishing.
    const deep = diffDocuments({ a: { b: { c: 1 } } }, { a: { b: { c: 2 } } }, { max_depth: 1 });
    assert.deepEqual(deep, {
      changes: [
        {
          path: "/a",
          change: "changed",
          before: '{"b":{"c":1}}',
          after: '{"b":{"c":2}}',
          detail: "coarse",
        },
      ],
      change_count: 1,
      truncated: true,
    });

  });

  test("apply rejects payload errors at the command that failed", async () => {
    await openOrbit(tools);
    const both = envelope(await tools.call("animator_apply", { base_revision: 0, command: keyframe("chest", 0.1, 0.1), commands: [] }));
    assert.equal(both.error.code, "invalid_argument");
    assert.equal(both.error.message, "provide either command or commands, not both");

    const neither = envelope(await tools.call("animator_apply", { base_revision: 0 }));
    assert.equal(neither.error.message, "command or commands is required");

    const missingField = envelope(
      await tools.call("animator_apply", { base_revision: 0, command: { type: "set_keyframe", clip: "wave" } }),
    );
    assert.equal(missingField.error.code, "parse_error");
    assert.match(missingField.error.message, /^parse arguments: command type `set_keyframe`: missing field `node`/);

    const badVariant = envelope(await tools.call("animator_apply", { base_revision: 0, command: { type: "nonsense" } }));
    assert.match(badVariant.error.message, /^parse arguments: command type `nonsense`: /);

    const indexed = envelope(
      await tools.call("animator_apply", {
        base_revision: 0,
        commands: [keyframe("chest", 0.1, 0.1), { type: "set_keyframe" }],
      }),
    );
    assert.match(indexed.error.message, /^parse arguments: commands\[1\] type `set_keyframe`: /);

    // A declared tag longer than the echo limit is redacted instead of repeated.
    const longTag = `set_keyframe_${"x".repeat(40)}`;
    const redacted = envelope(await tools.call("animator_apply", { base_revision: 0, command: { type: longTag } }));
    assert.ok(!redacted.error.message.includes(longTag));
    assert.match(redacted.error.message, /\.\.\./);
  });

  test("sample returns the runtime pose and applies the node filter", async () => {
    await openOrbit(tools);
    const full = envelope(await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3 }));
    assert.equal(full.ok, true);
    assert.equal(full.revision, 0);
    assert.equal(full.sample.nodes.length, 14);

    const filtered = envelope(
      await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3, nodes: ["chest", "head"] }),
    );
    assert.deepEqual(filtered.sample.nodes.map((node) => node.id), ["chest", "head"]);

    const unknown = envelope(
      await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3, nodes: ["nope"] }),
    );
    assert.equal(unknown.error.code, "unknown_id");
    assert.equal(unknown.error.message, "unknown node nope");

    const badSkin = envelope(await tools.call("animator_sample", { clip: "wave", skin: "missing", time_s: 0.3 }));
    assert.equal(badSkin.error.code, "sample_error");
    assert.equal(badSkin.error.kind, "unknown_skin");
    assert.equal(badSkin.ok, false);

    const badArgs = await tools.call("animator_sample", { clip: "wave", skin: "orbit" });
    assert.match(envelope(badArgs).error.message, /parse arguments: missing field `time_s`/);
  });

  test("a spring chain bakes reproducibly and the baked keys stay editable", async () => {
    await openOrbit(tools);
    const spring = (id, node, stiffness, damping) => ({
      type: "add_constraint",
      id,
      name: id,
      enabled: true,
      kind: {
        kind: "spring_bone",
        node,
        stiffness,
        damping,
        gravity: { x: 0, y: -9.8 },
        max_offset: 20,
        history: { capacity: 64 },
      },
    });
    const head = (sample) => sample.nodes.find((node) => node.id === "head").local.translation;

    // Two springs on one parent→child path: the chest link feeds the head link,
    // so the sampled head position depends on both parameter sets.
    const plain = envelope(await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3 })).sample;
    const chest = envelope(
      await tools.call("animator_apply", { base_revision: 0, command: spring("spring_chest", "chest", 8, 0.25) }),
    );
    assert.deepEqual(chest, { ok: true, revision: 1 });
    const chest_only = envelope(await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3 })).sample;
    const chained = envelope(
      await tools.call("animator_apply", { base_revision: 1, command: spring("spring_head", "head", 20, 0.6) }),
    );
    assert.deepEqual(chained, { ok: true, revision: 2 });

    const chained_sample = envelope(await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3 })).sample;
    const repeated = envelope(await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3 })).sample;
    assert.deepEqual(chained_sample.nodes, repeated.nodes);
    assert.notDeepEqual(head(chest_only), head(chained_sample));
    assert.notDeepEqual(head(plain), head(chained_sample));

    // Spring-specific bake: every frame time of the baked clip reproduces the
    // unbaked chain solve exactly, and both stack entries become zero influence.
    const times = Array.from({ length: 41 }, (_, index) => index / 20);
    const before = [];
    for (const time_s of times) {
      before.push(envelope(await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s })).sample);
    }
    assert.deepEqual(
      envelope(await tools.call("animator_apply", { base_revision: 2, command: { type: "bake_modifiers", clip: "wave", fps: 20 } })),
      { ok: true, revision: 3 },
    );
    for (let index = 0; index < times.length; index += 1) {
      const baked = envelope(await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s: times[index] })).sample;
      for (let node = 0; node < baked.nodes.length; node += 1) {
        const unbaked = before[index].nodes[node].local;
        const solved = baked.nodes[node].local;
        assert.equal(solved.translation.x, unbaked.translation.x, `x ${baked.nodes[node].id} at ${times[index]}`);
        assert.equal(solved.translation.y, unbaked.translation.y, `y ${baked.nodes[node].id} at ${times[index]}`);
        assert.equal(solved.rotation_rad, unbaked.rotation_rad, `rotation ${baked.nodes[node].id} at ${times[index]}`);
      }
    }

    const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document;
    const clip = snapshot.clips.find((item) => item.id === "wave");
    const track = clip.transform_tracks.find((item) => item.node === "head");
    assert.equal(track.translation.length, 41);
    assert.equal(track.rotation.length, 41);
    assert.equal(track.scale.length, 41);
    assert.deepEqual(
      clip.influence_tracks.map((item) => [item.constraint, item.keys.map((key) => key.value)]),
      [["ik_1", [0]], ["spring_chest", [0]], ["spring_head", [0]]],
    );

    // Baked keys are ordinary editable keys: replacing one is sampled exactly
    // and is not re-solved by the still-present spring entries.
    const bakedKey = track.translation.find((key) => key.time_s === 0.3);
    const edited = { x: bakedKey.value.x + 5, y: bakedKey.value.y - 3 };
    assert.deepEqual(
      envelope(
        await tools.call("animator_apply", {
          base_revision: 3,
          command: { type: "set_keyframe", clip: "wave", node: "head", channel: "translation", time_s: 0.3, value: edited, interpolation: { mode: "linear" } },
        }),
      ),
      { ok: true, revision: 4 },
    );
    assert.deepEqual(head(envelope(await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3 })).sample), edited);
    const editedSnapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document;
    const editedTrack = editedSnapshot.clips.find((item) => item.id === "wave").transform_tracks.find((item) => item.node === "head");
    assert.deepEqual(editedTrack.translation.find((key) => key.time_s === 0.3).value, edited);
  });

  test("spring mass is configurable, validated and preserved through baking", async () => {
    const spring = (id, mass) => {
      const kind = {
        kind: "spring_bone",
        node: "head",
        stiffness: 20,
        damping: 0.6,
        gravity: { x: 0, y: -9.8 },
        max_offset: 20,
        history: { capacity: 64 },
      };
      if (mass !== undefined) kind.mass = mass;
      return { type: "add_constraint", id, name: id, enabled: true, kind };
    };
    const head = (sample) => sample.nodes.find((node) => node.id === "head").local.translation;
    const sampleAt = async (time_s) =>
      envelope(await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s })).sample;
    const headSeries = async (times) => {
      const series = [];
      for (const time_s of times) series.push(head(await sampleAt(time_s)));
      return series;
    };
    const constraints = async () =>
      envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document.constraints;
    const constraint = async (id) => (await constraints()).find((item) => item.id === id);
    const times = Array.from({ length: 41 }, (_, index) => index / 20);

    // Default compatibility: an omitted mass keeps the legacy unit-mass solve
    // and stays absent on the wire, so older documents replay exactly.
    await openOrbit(tools);
    assert.deepEqual(
      envelope(await tools.call("animator_apply", { base_revision: 0, command: spring("spring_default") })),
      { ok: true, revision: 1 },
    );
    const defaultSeries = await headSeries(times);
    const defaultConstraint = await constraint("spring_default");
    assert.equal(Object.hasOwn(defaultConstraint.kind, "mass"), false);

    // An explicit unit mass is the same tuning and serialises the same way.
    await openOrbit(tools);
    assert.deepEqual(
      envelope(await tools.call("animator_apply", { base_revision: 0, command: spring("spring_unit", 1) })),
      { ok: true, revision: 1 },
    );
    assert.deepEqual(await headSeries(times), defaultSeries);
    assert.equal(Object.hasOwn((await constraint("spring_unit")).kind, "mass"), false);

    // A non-unit mass changes the response and survives the round trip.
    await openOrbit(tools);
    assert.deepEqual(
      envelope(await tools.call("animator_apply", { base_revision: 0, command: spring("spring_heavy", 2.5) })),
      { ok: true, revision: 1 },
    );
    const heavySeries = await headSeries(times);
    assert.notDeepEqual(heavySeries, defaultSeries);
    assert.equal((await constraint("spring_heavy")).kind.mass, 2.5);

    // Baking a non-unit mass keeps every sampled key equal to the live solve
    // and keeps the authored mass on the recorded constraint.
    assert.deepEqual(
      envelope(
        await tools.call("animator_apply", { base_revision: 1, command: { type: "bake_modifiers", clip: "wave", fps: 20 } }),
      ),
      { ok: true, revision: 2 },
    );
    const bakedSeries = await headSeries(times);
    for (const [index, value] of bakedSeries.entries()) {
      assert.deepEqual(value, heavySeries[index], `head at ${times[index]}`);
    }
    const bakedSnapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document;
    assert.equal(bakedSnapshot.constraints.find((item) => item.id === "spring_heavy").kind.mass, 2.5);
    const bakedTrack = bakedSnapshot.clips
      .find((clip) => clip.id === "wave")
      .transform_tracks.find((track) => track.node === "head");
    assert.equal(bakedTrack.translation.length, times.length);
    assert.deepEqual(
      bakedSnapshot.clips
        .find((clip) => clip.id === "wave")
        .influence_tracks.map((track) => [track.constraint, track.keys.map((key) => key.value)]),
      [["ik_1", [0]], ["spring_heavy", [0]]],
    );

    // Non-positive or non-finite masses are rejected and leave no constraint.
    for (const mass of [0, -2.5]) {
      await openOrbit(tools);
      const rejected = envelope(
        await tools.call("animator_apply", { base_revision: 0, command: spring("spring_bad", mass) }),
      );
      assert.equal(rejected.ok, false);
      assert.equal(rejected.error.code, "invalid_document");
      assert.match(rejected.error.message, /mass/);
      assert.match(rejected.error.message, /greater than zero/);
      assert.equal((await constraints()).some((item) => item.id === "spring_bad"), false);
    }
  });

  test("two-bone IK stretch and squash limits are authored, bounded and persistent", async () => {
    // The committed Orbit rig already carries the two-bone chain
    // `upper_arm.R -> forearm.R -> joint_2`; `joint_1` is its target node and
    // hangs off the identity root, so its local translation is a world point.
    const root = "upper_arm.R";
    const twoBoneIk = (id, limits = {}) => {
      const kind = {
        kind: "two_bone_ik",
        root,
        mid: "forearm.R",
        tip: "joint_2",
        target: "joint_1",
        pole: null,
      };
      if (limits.stretch_limit !== undefined) kind.stretch_limit = limits.stretch_limit;
      if (limits.squash_limit !== undefined) kind.squash_limit = limits.squash_limit;
      return { type: "add_constraint", id, name: id, enabled: true, kind };
    };
    const snapshot = async () => envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document;
    const constraints = async () => (await snapshot()).constraints;
    const constraint = async (id) => (await constraints()).find((item) => item.id === id);
    const sample = async () =>
      envelope(await tools.call("animator_sample", { skin: "orbit", time_s: 0 })).sample;
    const scaleOf = async () => sample().then((pose) => pose.nodes.find((node) => node.id === root).local.scale);
    const moveTarget = async (point) => {
      const document = await snapshot();
      document.skeleton.nodes.find((node) => node.id === "joint_1").local.translation = point;
      const base_revision = envelope(await tools.call("animator_inspect", {})).revision;
      const moved = envelope(
        await tools.call("animator_apply", { base_revision, command: { type: "replace_document", document } }),
      );
      assert.equal(moved.ok, true, `target move: ${JSON.stringify(moved.error)}`);
      return moved.revision;
    };
    const assertScale = (scale, expected) => {
      // The chain scales uniformly: both axes carry the same bounded factor.
      assert.ok(Math.abs(scale.x - expected) < 1e-9, `expected scale ${expected}, got ${scale.x}`);
      assert.ok(Math.abs(scale.y - expected) < 1e-9, `expected scale ${expected}, got ${scale.y}`);
    };

    await openOrbit(tools);
    const rootWorld = (await sample()).nodes.find((node) => node.id === root).world;
    const far = { x: 5000, y: rootWorld.ty };
    const near = { x: rootWorld.tx, y: rootWorld.ty };

    // Legacy default: absent limits keep the chain rigid, so a distant target
    // still samples the rest reach and the wire keeps the fields absent.
    let revision = await moveTarget(far);
    assert.deepEqual(
      envelope(await tools.call("animator_apply", { base_revision: revision, command: twoBoneIk("ik_plain") })),
      { ok: true, revision: revision + 1 },
    );
    revision += 1;
    assertScale(await scaleOf(), 1);
    const plainKind = (await constraint("ik_plain")).kind;
    assert.equal(Object.hasOwn(plainKind, "stretch_limit"), false);
    assert.equal(Object.hasOwn(plainKind, "squash_limit"), false);

    // The constraint is an ordinary undoable edit.
    const undone = envelope(await tools.call("animator_undo", { base_revision: revision }));
    assert.equal(undone.ok, true);
    revision = undone.revision;
    assert.equal((await constraints()).some((item) => item.id === "ik_plain"), false);
    const redone = envelope(await tools.call("animator_redo", { base_revision: revision }));
    assert.equal(redone.ok, true);
    revision = redone.revision;
    assert.equal(Object.hasOwn((await constraint("ik_plain")).kind, "stretch_limit"), false);

    // Adding a stretch limit through update_constraint saturates at the bound:
    // the request distance / rest reach is far beyond 1 + 0.2.
    const limited = envelope(
      await tools.call("animator_apply", {
        base_revision: revision,
        command: { type: "update_constraint", id: "ik_plain", kind: twoBoneIk("ik_plain", { stretch_limit: 0.2 }).kind },
      }),
    );
    assert.deepEqual(limited, { ok: true, revision: revision + 1 });
    revision += 1;
    assert.equal((await constraint("ik_plain")).kind.stretch_limit, 0.2);
    assertScale(await scaleOf(), 1.2);

    // A target at the chain root asks for scale 0. With no squash limit the
    // chain stays rigid there; the added squash limit then clamps the request.
    revision = await moveTarget(near);
    assertScale(await scaleOf(), 1);
    assert.deepEqual(
      envelope(
        await tools.call("animator_apply", {
          base_revision: revision,
          command: { type: "update_constraint", id: "ik_plain", kind: twoBoneIk("ik_plain", { squash_limit: 0.25 }).kind },
        }),
      ),
      { ok: true, revision: revision + 1 },
    );
    revision += 1;
    assertScale(await scaleOf(), 0.75);

    // The authored limits round-trip through RON and keep the same solve.
    const exported = envelope(await tools.call("animator_export", { format: "ron" }));
    assert.equal(exported.ok, true);
    const squashed = await scaleOf();
    const reopened = envelope(await tools.call("animator_open", { content: exported.document }));
    assert.equal(reopened.ok, true);
    assert.deepEqual((await constraint("ik_plain")).kind.squash_limit, 0.25);
    assert.deepEqual(await scaleOf(), squashed);

    // Invalid limits are rejected before the document changes: a negative
    // stretch and a squash outside 0..1 both fail validation.
    for (const limits of [{ stretch_limit: -0.1 }, { squash_limit: 1.5 }, { squash_limit: -1 }]) {
      const base_revision = envelope(await tools.call("animator_inspect", {})).revision;
      const rejected = envelope(
        await tools.call("animator_apply", {
          base_revision,
          command: { type: "add_constraint", id: "ik_bad", name: "ik_bad", enabled: true, kind: twoBoneIk("ik_bad", limits).kind },
        }),
      );
      assert.equal(rejected.ok, false);
      assert.equal(rejected.error.code, "invalid_document");
      assert.match(rejected.error.message, /stretch_limit|squash_limit/);
      assert.equal((await constraints()).some((item) => item.id === "ik_bad"), false);
      assert.equal(envelope(await tools.call("animator_inspect", {})).revision, base_revision);
    }

    // A rejected update leaves the authored limits untouched as well.
    const base_revision = envelope(await tools.call("animator_inspect", {})).revision;
    const badUpdate = envelope(
      await tools.call("animator_apply", {
        base_revision,
        command: { type: "update_constraint", id: "ik_plain", kind: twoBoneIk("ik_plain", { stretch_limit: -2 }).kind },
      }),
    );
    assert.equal(badUpdate.ok, false);
    assert.equal((await constraint("ik_plain")).kind.stretch_limit, undefined);
    assert.deepEqual((await constraint("ik_plain")).kind.squash_limit, 0.25);
  });

  test("analyze reports a summary, a full report and honours base_revision", async () => {
    await openOrbit(tools);
    const summary = envelope(await tools.call("animator_analyze", { clip: "wave", skin: "orbit", sample_count: 5 }));
    assert.equal(summary.ok, true);
    assert.equal(summary.summary.clip, "wave");
    assert.equal(summary.summary.sample_count, 5);
    assert.equal(summary.summary.node_count, 14);
    assert.equal(summary.summary.issue_count, 0);

    const full = envelope(await tools.call("animator_analyze", { clip: "wave", skin: "orbit", sample_count: 5, mode: "full" }));
    assert.deepEqual(Object.keys(full), ["ok", "report", "revision"]);
    assert.equal(full.report.nodes.length, 14);

    const issues = envelope(
      await tools.call("animator_analyze", {
        clip: "wave",
        skin: "orbit",
        sample_count: 6,
        thresholds: { speed_units_per_s: 0.01, rotation_rad_per_s: 0.01 },
      }),
    );
    assert.ok(issues.summary.issue_count > 0);
    assert.equal(issues.summary.issue_warning_count, issues.summary.issue_count);

    const stale = envelope(await tools.call("animator_analyze", { clip: "wave", skin: "orbit", sample_count: 5, base_revision: 9 }));
    assert.equal(stale.error.code, "stale_revision");
    assert.deepEqual([stale.error.expected, stale.error.actual], [9, 0]);

    const unknownClip = envelope(await tools.call("animator_analyze", { clip: "missing", skin: "orbit", sample_count: 4 }));
    assert.equal(unknownClip.error.code, "motion_error");
  });

  // Jerk is read from the world-origin acceleration series. The summary carries
  // the worst peak in rig units per second cubed and a threshold turns that peak
  // into one warning located at the node and its grid sample time.
  test("analyze reports jerk peaks and honours the jerk threshold", async () => {
    const translation = (time_s, value) => ({
      type: "set_keyframe",
      clip: "wave",
      node: "root",
      channel: "translation",
      time_s,
      value,
      interpolation: { mode: "linear" },
    });
    const applyAll = async (surface, keys) => {
      let revision = envelope(await surface.call("animator_inspect", {})).revision;
      for (const [time_s, value] of keys) {
        const applied = envelope(
          await surface.call("animator_apply", { base_revision: revision, command: translation(time_s, value) }),
        );
        assert.equal(applied.ok, true);
        revision = applied.revision;
      }
      return revision;
    };

    // Constant world velocity 1 unit/s in each axis: acceleration and jerk are
    // numerically zero, so even a tiny limit surfaces nothing for the root.
    const smooth = await createStandalone();
    try {
      await smooth.call("animator_open", { content: orbitRon });
      const revision = await applyAll(smooth, [[0, [0, 0]], [2, [2, 2]]]);
      const full = envelope(
        await smooth.call("animator_analyze", {
          clip: "wave",
          skin: "orbit",
          sample_count: 21,
          mode: "full",
          thresholds: { jerk_units_per_s3: 1e-6 },
        }),
      );
      const body = full.report.nodes.find((node) => node.node === "root");
      assert.ok(body.jerk_peak_units_per_s3 < 1e-9, String(body.jerk_peak_units_per_s3));
      // Floating rounding leaves a peak time anywhere on the grid; only the
      // magnitude is meaningful when nothing jerks.
      assert.ok(body.jerk_peak_time_s >= 0 && body.jerk_peak_time_s <= 2, String(body.jerk_peak_time_s));
      assert.equal(full.report.issues.filter((issue) => issue.node === "root").length, 0);
      // A read-only analysis never moves the revision.
      assert.equal(full.revision, revision);
      assert.equal(envelope(await smooth.call("animator_inspect", {})).revision, revision);
    } finally {
      await smooth.close();
    }

    // Piecewise linear 0 -> 1 at 0.5 s -> 0 at 1 s sampled every 0.1 s: the
    // velocity kink yields a 200 units/s^3 two-lobe jerk signature one grid
    // step from the kink, so the peak time is asserted within one sample step.
    const kinked = await createStandalone();
    try {
      await kinked.call("animator_open", { content: orbitRon });
      const revision = await applyAll(kinked, [[0, [0, 0]], [0.5, [0, 1]], [1, [0, 0]]]);
      const full = envelope(
        await kinked.call("animator_analyze", {
          clip: "wave",
          skin: "orbit",
          sample_count: 21,
          mode: "full",
          thresholds: { jerk_units_per_s3: 1 },
        }),
      );
      const body = full.report.nodes.find((node) => node.node === "root");
      assert.ok(Math.abs(body.jerk_peak_units_per_s3 - 200) < 1e-6, String(body.jerk_peak_units_per_s3));
      assert.ok(Math.abs(body.jerk_peak_time_s - 0.5) <= 0.1 + 1e-12, String(body.jerk_peak_time_s));
      const jerk = full.report.issues.filter((issue) => issue.node === "root");
      assert.equal(jerk.length, 1);
      assert.equal(jerk[0].kind, "jerk_spike");
      assert.equal(jerk[0].severity, "warning");
      assert.equal(jerk[0].threshold, 1);
      assert.equal(jerk[0].time_s, body.jerk_peak_time_s);
      assert.equal(jerk[0].value, body.jerk_peak_units_per_s3);
      // Bounded output: the issue list never exceeds the runtime cap, and the
      // summary reports the worst peak with its own timestamp.
      assert.ok(full.report.issues.length <= 64, String(full.report.issues.length));
      const summary = envelope(
        await kinked.call("animator_analyze", {
          clip: "wave",
          skin: "orbit",
          sample_count: 21,
          thresholds: { jerk_units_per_s3: 1 },
        }),
      );
      const worst = Math.max(...full.report.nodes.map((node) => node.jerk_peak_units_per_s3));
      assert.equal(summary.summary.jerk_peak.units_per_s3, worst);
      assert.ok(summary.summary.jerk_peak.time_s >= 0);
      assert.equal(typeof summary.summary.jerk_peak.node, "string");
      // An invalid limit is a motion error with the runtime field, and no
      // analysis touched the store or its revision.
      const invalid = envelope(
        await kinked.call("animator_analyze", {
          clip: "wave",
          skin: "orbit",
          sample_count: 21,
          thresholds: { jerk_units_per_s3: -1 },
        }),
      );
      assert.equal(invalid.error.code, "motion_error");
      assert.equal(invalid.error.kind, "invalid_issue_threshold");
      assert.equal(invalid.error.field, "jerk_units_per_s3");
      assert.equal(invalid.revision, revision);
      assert.equal(envelope(await kinked.call("animator_inspect", {})).revision, revision);
    } finally {
      await kinked.close();
    }
  });

  // Path turns come from the same uniform samples as velocity and acceleration.
  // A polyline corner and a smooth arc with the same total turn must separate on
  // the summary surface without asking silently for more samples.
  test("analyze path turns separate a polyline corner from an arc", async () => {
    const turnRon = (name, keys) => `(
      schema_version: 1,
      name: "${name}",
      units: (pixels_per_unit: 1.0),
      skeleton: (nodes: [(
        id: "root", name: "Root", parent: None,
        rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        length: None,
      )]),
      slots: [],
      skins: [(id: "default", name: "Default", slots: [])],
      default_skin: "default",
      layers: [],
      clips: [(id: "move", name: "Move", duration_s: 1.0, looping: false${keys === null ? "" : `,
        transform_tracks: [(
          node: "root",
          translation: [${keys
            .map(([t, x, y]) => `(time_s: ${t.toFixed(6)}, value: (x: ${x.toFixed(6)}, y: ${y.toFixed(6)}))`)
            .join(", ")}],
        )]`})],
    )`;
    const corner = turnRon("turn_corner", [
      [0.0, 0.0, 0.0],
      [0.5, 1.0, 0.0],
      [1.0, 1.0, 1.0],
    ]);
    const arcKeys = Array.from({ length: 65 }, (_, index) => {
      const fraction = index / 64;
      const angle = -Math.PI / 2 + fraction * (Math.PI / 2);
      return [fraction, Math.cos(angle), Math.sin(angle)];
    });
    const arc = turnRon("turn_arc", arcKeys);
    const close = (actual, expected, epsilon = 1e-9) =>
      assert.ok(Math.abs(actual - expected) < epsilon, `expected ${expected}, got ${actual}`);

    const open = async (content) => {
      const opened = envelope(await tools.call("animator_open", { content }));
      assert.equal(opened.ok, true);
      return opened.revision;
    };
    const analyzeTurn = async (node) => {
      const full = envelope(await tools.call("animator_analyze", {
        clip: "move", skin: "default", sample_count: 9, mode: "full",
      }));
      const reportNode = full.report.nodes.find((item) => item.node === node);
      return { full, turn: reportNode.path_turn };
    };

    const cornerRevision = await open(corner);
    const cornerResult = await analyzeTurn("root");
    close(cornerResult.turn.max_turn_rad, Math.PI / 2);
    close(cornerResult.turn.total_turn_rad, Math.PI / 2);
    close(cornerResult.turn.corner_ratio, 1.0);
    close(cornerResult.turn.max_turn_time_s, 0.5);
    const cornerSummary = envelope(await tools.call("animator_analyze", {
      clip: "move", skin: "default", sample_count: 9,
    }));
    assert.equal(cornerSummary.revision, cornerRevision);
    assert.equal(cornerSummary.summary.samples_evaluated, cornerResult.full.report.samples_evaluated);
    assert.equal(cornerSummary.summary.path_turn_peak.node, "root");
    close(cornerSummary.summary.path_turn_peak.max_turn_rad, Math.PI / 2);
    close(cornerSummary.summary.path_turn_peak.corner_ratio, 1.0);

    const arcRevision = await open(arc);
    const arcResult = await analyzeTurn("root");
    close(arcResult.turn.max_turn_rad, Math.PI / 2 / 8, 1e-5);
    close(arcResult.turn.total_turn_rad, (Math.PI / 2) * (7 / 8), 1e-5);
    close(arcResult.turn.corner_ratio, 1 / 7, 1e-5);
    const arcSummary = envelope(await tools.call("animator_analyze", {
      clip: "move", skin: "default", sample_count: 9,
    }));
    assert.equal(arcSummary.revision, arcRevision);
    close(arcSummary.summary.path_turn_peak.max_turn_rad, Math.PI / 2 / 8, 1e-5);
    close(arcSummary.summary.path_turn_peak.corner_ratio, 1 / 7, 1e-5);

    // Stationary and legacy documents without a motion track report a zero turn
    // rather than omitting the field or producing NaN.
    const stillRevision = await open(turnRon("turn_still", [
      [0.0, 0.5, -0.5],
      [0.5, 0.5, -0.5],
      [1.0, 0.5, -0.5],
    ]));
    const still = await analyzeTurn("root");
    assert.deepEqual(still.turn, {
      max_turn_rad: 0, max_turn_time_s: 0, total_turn_rad: 0, corner_ratio: 0,
    });
    const stillSummary = envelope(await tools.call("animator_analyze", {
      clip: "move", skin: "default", sample_count: 9,
    }));
    assert.equal(stillSummary.revision, stillRevision);
    assert.equal(stillSummary.summary.path_turn_peak.max_turn_rad, 0);
    assert.equal(stillSummary.summary.path_turn_peak.corner_ratio, 0);

    // A legacy clip with no transform tracks keeps its old summary shape and
    // still reports a zero turn on the added field.
    await open(turnRon("turn_legacy", null));
    const legacy = await analyzeTurn("root");
    assert.deepEqual(legacy.turn, {
      max_turn_rad: 0, max_turn_time_s: 0, total_turn_rad: 0, corner_ratio: 0,
    });
  });

  // Regression: the adapter deserialises the analyze request itself, so a
  // rejected nested member used to reach the client as the adapter's own
  // `parse request: ... at line 1 column N` text. The Rust server answers
  // `parse arguments: {detail}` with no byte position; this surface must match
  // that exactly, and no other surface may lose its own prefix.
  test("analyze argument parse errors keep the parse arguments prefix and no byte position", async () => {
    await openOrbit(tools);
    await tools.call("animator_apply", { base_revision: 0, command: keyframe("upper_arm.L", 0.25, 0.5) });

    const unknownMember = await tools.call("animator_analyze", {
      clip: "wave",
      skin: "orbit",
      sample_count: 3,
      thresholds: { nope_units: 1 },
    });
    assert.equal(unknownMember.isError, true);
    // Byte-identical to the reference server, including key order and revision.
    assert.equal(
      unknownMember.content[0].text,
      '{"ok":false,"revision":1,"error":{"code":"parse_error","message":"parse arguments: unknown field `nope_units`, ' +
        'expected one of `joint_break_units`, `loop_gap_units`, `loop_velocity_units_per_s`, `speed_units_per_s`, ' +
        '`rotation_rad_per_s`, `jerk_units_per_s3`, `ground_y_units`, `ground_nodes`"}}',
    );

    const badType = await tools.call("animator_analyze", {
      clip: "wave",
      skin: "orbit",
      sample_count: 3,
      thresholds: { speed_units_per_s: "x" },
    });
    assert.equal(badType.isError, true);
    assert.equal(
      badType.content[0].text,
      `{"ok":false,"revision":1,"error":{"code":"parse_error","message":"parse arguments: invalid type: string \\"x\\", expected f64"}}`,
    );

    const badWindow = envelope(
      await tools.call("animator_analyze", {
        clip: "wave",
        skin: "orbit",
        sample_count: 3,
        contact_windows: [{ nope: 1 }],
      }),
    );
    assert.equal(badWindow.error.code, "parse_error");
    assert.equal(
      badWindow.error.message,
      "parse arguments: unknown field `nope`, expected one of `node`, `start_s`, `end_s`, `max_slide_units`, `target`",
    );

    for (const result of [unknownMember, badType]) {
      const message = envelope(result).error.message;
      assert.ok(message.startsWith("parse arguments: "), message);
      assert.ok(!message.includes("parse request:"), message);
      assert.ok(!/ at line \d+ column \d+$/.test(message), message);
    }

    // Every other surface keeps its own prefix and detail.
    const applyParse = envelope(await tools.call("animator_apply", { base_revision: 1, command: { type: "nonsense" } }));
    assert.match(applyParse.error.message, /^parse arguments: command type `nonsense`: /);
    const generateParse = envelope(
      await tools.call("animator_generate", { base_revision: 1, kind: "breathing", request: {} }),
    );
    assert.match(generateParse.error.message, /^parse breathing request: missing field /);
  });

  // Regression: the reference deserialises arguments from a JSON value, so its
  // members are visited in sorted key order, a rejected nested member keeps that
  // position, a missing member is reported last, and every argument failure is
  // resolved before `base_revision` is looked at. Each expected message below is
  // the byte-exact reference text.
  test("analyze arguments fail in reference sorted order before the revision check", async () => {
    await openOrbit(tools);
    await tools.call("animator_apply", { base_revision: 0, command: keyframe("upper_arm.L", 0.25, 0.5) });

    const parseMessage = async (args) => {
      const result = await tools.call("animator_analyze", args);
      assert.equal(result.isError, true);
      const parsedError = envelope(result).error;
      assert.equal(parsedError.code, "parse_error");
      return parsedError.message;
    };

    // The documented case: a malformed thresholds member outranks a stale
    // base_revision, while a clip the document does not have does not.
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", sample_count: 3, base_revision: 99, thresholds: { nope_units: 1 } }),
      "parse arguments: unknown field `nope_units`, expected one of `joint_break_units`, `loop_gap_units`, " +
        "`loop_velocity_units_per_s`, `speed_units_per_s`, `rotation_rad_per_s`, `jerk_units_per_s3`, `ground_y_units`, `ground_nodes`",
    );
    const stale = envelope(
      await tools.call("animator_analyze", { clip: "missing", skin: "orbit", sample_count: 3, base_revision: 99 }),
    );
    assert.equal(stale.error.code, "stale_revision");

    // `base_revision` sorts before `clip`, so its type failure is reported.
    assert.equal(
      await parseMessage({ clip: 5, skin: "orbit", sample_count: 3, base_revision: "x" }),
      'parse arguments: invalid type: string "x", expected f64',
    );
    // `mode` sorts before `thresholds` but after `contact_windows` and
    // `joint_limits`, and those nested members are deserialised by the adapter.
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", sample_count: 3, thresholds: { nope_units: 1 }, mode: "bogus" }),
      "parse arguments: unknown variant `bogus`, expected `summary`, `full` or `report`",
    );
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", sample_count: 3, contact_windows: [{ a: 1 }], mode: "bogus" }),
      "parse arguments: unknown field `a`, expected one of `node`, `start_s`, `end_s`, `max_slide_units`, `target`",
    );
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", sample_count: 3, joint_limits: [{ b: 1 }], mode: "bogus" }),
      "parse arguments: unknown field `b`, expected one of `node`, `min_rad`, `max_rad`",
    );
    // A member inside `thresholds` is visited sorted as well.
    assert.equal(
      await parseMessage({
        clip: "wave",
        skin: "orbit",
        sample_count: 3,
        thresholds: { speed_units_per_s: "x", loop_gap_units: "y" },
      }),
      'parse arguments: invalid type: string "y", expected f64',
    );
    // Unknown members fail at their own sorted position.
    assert.equal(
      await parseMessage({ aaa: 1, clip: 5, skin: "orbit", sample_count: 3 }),
      "parse arguments: unknown field `aaa`, expected one of `clip`, `pose`, `skin`, `sample_count`, " +
        "`contact_windows`, `joint_limits`, `thresholds`, `base_revision`, `mode`, `target`, `report`",
    );
    assert.equal(
      await parseMessage({ clip: 5, skin: "orbit", sample_count: 3, zzz: 1 }),
      "parse arguments: invalid type: integer `5`, expected a string",
    );
    // A missing required member is only reported once present members parsed,
    // including a rejected nested one.
    assert.equal(
      await parseMessage({ skin: "orbit", sample_count: 3, thresholds: { nope_units: 1 } }),
      "parse arguments: unknown field `nope_units`, expected one of `joint_break_units`, `loop_gap_units`, " +
        "`loop_velocity_units_per_s`, `speed_units_per_s`, `rotation_rad_per_s`, `jerk_units_per_s3`, `ground_y_units`, `ground_nodes`",
    );
    assert.equal(await parseMessage({}), "parse arguments: missing field `clip`");
    assert.equal(await parseMessage({ clip: "wave" }), "parse arguments: missing field `skin`");
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit" }),
      "parse arguments: missing field `sample_count`",
    );
    // `sample_count` is a u32 in the reference argument struct.
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", sample_count: "x" }),
      'parse arguments: invalid type: string "x", expected u32',
    );
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", sample_count: -1 }),
      "parse arguments: invalid value: integer `-1`, expected u32",
    );
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", sample_count: 4_294_967_296 }),
      "parse arguments: invalid value: integer `4294967296`, expected u32",
    );
    // An explicit null nested member is rejected by the adapter exactly as the
    // reference rejects it, while a null `pose` stays optional.
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", sample_count: 3, contact_windows: null }),
      "parse arguments: invalid type: null, expected a sequence",
    );
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", sample_count: 3, thresholds: null }),
      "parse arguments: invalid type: null, expected struct MotionThresholdArgs",
    );

    // The guards are untouched: a well-formed request still succeeds and still
    // reports an unknown clip as a motion error, not as a parse error.
    const summary = envelope(await tools.call("animator_analyze", { clip: "wave", skin: "orbit", sample_count: 3 }));
    assert.equal(summary.ok, true);
    assert.equal(summary.revision, 1);
  });

  // Regression: `animator_sample` has no `base_revision`, but its members follow
  // the same reference order, so a bad `nodes` member outranks a bad `time_s`
  // member and both outrank a missing `skin`.
  test("sample arguments fail in reference sorted order", async () => {
    await openOrbit(tools);
    const parseMessage = async (args) => {
      const result = await tools.call("animator_sample", args);
      assert.equal(result.isError, true);
      const parsedError = envelope(result).error;
      assert.equal(parsedError.code, "parse_error");
      return parsedError.message;
    };

    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", time_s: "x", nodes: 5 }),
      "parse arguments: invalid type: integer `5`, expected a sequence",
    );
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", time_s: "x" }),
      'parse arguments: invalid type: string "x", expected f64',
    );
    assert.equal(
      await parseMessage({ time_s: "x" }),
      'parse arguments: invalid type: string "x", expected f64',
    );
    assert.equal(await parseMessage({}), "parse arguments: missing field `skin`");
    assert.equal(await parseMessage({ clip: "wave" }), "parse arguments: missing field `skin`");
    assert.equal(await parseMessage({ skin: "orbit" }), "parse arguments: missing field `time_s`");
    assert.equal(
      await parseMessage({ clip: 5, skin: "orbit", time_s: 0.3, nodes: 5 }),
      "parse arguments: invalid type: integer `5`, expected a string",
    );
    assert.equal(
      await parseMessage({ aaa: 1, clip: "wave", skin: "orbit", time_s: 0.3, nodes: 5 }),
      "parse arguments: unknown field `aaa`, expected one of `clip`, `pose`, `skin`, `time_s`, `nodes`",
    );
    assert.equal(
      await parseMessage({ clip: "wave", skin: "orbit", nodes: 5, zzz: 1 }),
      "parse arguments: invalid type: integer `5`, expected a sequence",
    );

    // The guards are untouched: a valid request still samples.
    const sampled = envelope(
      await tools.call("animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3, nodes: ["chest"] }),
    );
    assert.equal(sampled.ok, true);
    assert.deepEqual(sampled.sample.nodes.map((node) => node.id), ["chest"]);
  });

  // Regression: the reference argument enums have data variants, so a non-string
  // mode/format/kind is rejected with serde's `expected string or map` wording.
  test("enum-valued arguments reject non-strings with the reference wording", async () => {
    await openOrbit(tools);
    const message = async (name, args) => envelope(await tools.call(name, args)).error.message;
    assert.equal(
      await message("animator_inspect", { mode: 5 }),
      "parse arguments: invalid type: integer `5`, expected string or map",
    );
    assert.equal(
      await message("animator_inspect", { mode: null }),
      "parse arguments: invalid type: null, expected string or map",
    );
    assert.equal(
      await message("animator_export", { format: 5 }),
      "parse arguments: invalid type: integer `5`, expected string or map",
    );
    assert.equal(
      await message("animator_analyze", { clip: "wave", skin: "orbit", sample_count: 3, mode: 5 }),
      "parse arguments: invalid type: integer `5`, expected string or map",
    );
    assert.equal(
      await message("animator_generate", { base_revision: 0, kind: null, request: {} }),
      "parse arguments: invalid type: null, expected string or map",
    );
    // Unknown variants keep the enumerated wording.
    assert.equal(
      await message("animator_inspect", { mode: "bogus" }),
      "parse arguments: unknown variant `bogus`, expected `summary`, `snapshot`, `order`, `limits`, `symmetry`, `contact_points`, `rig`, `contact_windows` or `landmarks`",
    );
  });

  // Regression: a `__proto__` member of a parsed JSON object is an own member, so
  // it must survive argument handling and be rejected as an unknown field at
  // every level. Re-keying nested members with plain assignment used to swallow
  // it, silently accepting the request.
  test("a __proto__ member from parsed JSON is rejected as an unknown field", async () => {
    await openOrbit(tools);
    // Arguments arrive as JSON text, exactly like a client request.
    const argumentsFrom = (json) => JSON.parse(json);
    const rejectedAsProto = async (json) => {
      const args = argumentsFrom(json);
      const result = await tools.call("animator_analyze", args);
      assert.equal(result.isError, true);
      const parsedError = envelope(result).error;
      assert.equal(parsedError.code, "parse_error");
      assert.match(parsedError.message, /^parse arguments: unknown field `__proto__`, expected one of /);
    };

    await rejectedAsProto('{"clip":"wave","skin":"orbit","sample_count":3,"thresholds":{"__proto__":{"polluted":true}}}');
    await rejectedAsProto(
      '{"clip":"wave","skin":"orbit","sample_count":3,"contact_windows":[{"__proto__":{"polluted":true}}]}',
    );
    await rejectedAsProto('{"__proto__":{"polluted":true},"clip":"wave","skin":"orbit","sample_count":3}');

    // The rejected calls changed nothing: no revision, no polluted prototype.
    const after = envelope(await tools.call("animator_inspect", {}));
    assert.equal(after.ok, true);
    assert.equal(after.revision, 0);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);

    // A valid analyze request still succeeds at the same revision.
    const summary = envelope(await tools.call("animator_analyze", { clip: "wave", skin: "orbit", sample_count: 3 }));
    assert.equal(summary.ok, true);
    assert.equal(summary.revision, 0);
  });

  test("export round-trips the document through RON and JSON", async () => {
    await openOrbit(tools);
    const before = envelope(await tools.call("animator_inspect", {}));
    const json = envelope(await tools.call("animator_export", { format: "json" }));
    assert.deepEqual(Object.keys(json), ["document", "format", "ok", "revision"]);
    assert.equal(json.format, "json");
    assert.equal(JSON.parse(json.document).clips.length, 2);

    const ron = envelope(await tools.call("animator_export", { format: "ron" }));
    assert.equal(ron.format, "ron");
    const defaulted = envelope(await tools.call("animator_export", {}));
    assert.equal(defaulted.format, "json");

    const reopened = envelope(await tools.call("animator_open", { content: ron.document }));
    assert.equal(reopened.ok, true);
    assert.equal(reopened.format, "ron");
    assert.deepEqual(reopened.summary, before.summary);
    assert.equal((await tools.call("animator_export", { format: "json" })).content[0].text, JSON.stringify(json));
  });

  test("generate inserts one undoable clip and rejects collisions", async () => {
    await openOrbit(tools);
    const request = {
      clip: "breath_loop",
      name: "Breathing",
      torso: "chest",
      duration_s: 2.4,
      torso_translation_units: { x: 0.0, y: 0.5 },
      torso_rotation_rad: 0.04,
      easing: { control1: { x: 0.37, y: 0.0 }, control2: { x: 0.63, y: 1.0 } },
    };
    const generated = envelope(await tools.call("animator_generate", { base_revision: 0, kind: "breathing", request }));
    assert.equal(generated.ok, true);
    assert.equal(generated.revision, 1);
    assert.equal(generated.clip, "breath_loop");
    assert.equal(generated.kind, "breathing");
    assert.equal(generated.node_ids.length, 1);
    assert.equal(generated.key_count, 6);

    const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(snapshot.document.clips.length, 3);
    assert.equal(snapshot.document.clips.at(-1).id, "breath_loop");

    const collision = envelope(await tools.call("animator_generate", { base_revision: 1, kind: "breathing", request }));
    assert.equal(collision.error.code, "procedural_error");
    assert.equal(collision.error.kind, "duplicate_clip");

    const walk = {
      clip: "walk_loop",
      name: "Walk",
      bindings: {
        left_leg: "thigh.L",
        right_leg: "thigh.R",
        left_arm: "upper_arm.L",
        right_arm: "upper_arm.R",
        torso: "chest",
      },
      duration_s: 1.0,
      leg_swing_rad: 0.5,
      arm_swing_rad: 0.3,
      torso_bob_units: { x: 0.0, y: 0.15 },
      phases: { leg_phase_offset_cycles: 0.5, arm_phase_offset_cycles: 0.5, torso_phase_offset_cycles: 0.0 },
      easing: { control1: { x: 0.37, y: 0.0 }, control2: { x: 0.63, y: 1.0 } },
    };
    const walked = envelope(await tools.call("animator_generate", { base_revision: 1, kind: "walk_cycle", request: walk }));
    assert.equal(walked.ok, true);
    assert.equal(walked.clip, "walk_loop");
    assert.equal(walked.kind, "walk_cycle");

    // Unknown request members are ignored, exactly like the Rust request struct.
    const withExtra = envelope(
      await tools.call("animator_generate", {
        base_revision: 2,
        kind: "breathing",
        request: { ...request, clip: "breath_again", unknown_member: true },
      }),
    );
    assert.equal(withExtra.ok, true);
    assert.equal(withExtra.clip, "breath_again");

    const stale = envelope(await tools.call("animator_generate", { base_revision: 1, kind: "breathing", request }));
    assert.equal(stale.error.code, "stale_revision");

    const badRequest = envelope(await tools.call("animator_generate", { base_revision: 3, kind: "breathing", request: {} }));
    assert.equal(badRequest.error.code, "parse_error");
    assert.match(badRequest.error.message, /^parse breathing request: missing field /);

    assert.equal((await tools.call("animator_undo", { base_revision: 3 })).content[0].text, '{"ok":true,"revision":4}');
    assert.equal(envelope(await tools.call("animator_inspect", {})).summary.clip_count, 4);
  });
});

test("history reports an empty stack on a fresh surface", async () => {
  const tools = await createStandalone();
  try {
    await openOrbit(tools);
    const undo = envelope(await tools.call("animator_undo", { base_revision: 0 }));
    assert.deepEqual(undo, {
      ok: false,
      revision: 0,
      error: { code: "invalid_argument", message: "nothing to undo" },
    });
    const redo = envelope(await tools.call("animator_redo", { base_revision: 0 }));
    assert.equal(redo.error.message, "nothing to redo");
    const badBase = envelope(await tools.call("animator_undo", { base_revision: -1 }));
    assert.equal(badBase.error.code, "parse_error");
    assert.match(badBase.error.message, /parse arguments: invalid value: integer `-1`, expected u64/);
  } finally {
    await tools.close();
  }
});

test("surfaces are isolated from one another", async () => {
  const first = await createStandalone();
  const second = await createStandalone();
  try {
    const opened = envelope(await first.call("animator_open", { content: orbitRon }));
    assert.equal(opened.ok, true);
    assert.equal(first.isLoaded(), true);
    assert.equal(second.isLoaded(), false);
    assert.equal(second.revision(), 0);
    const stillEmpty = envelope(await second.call("animator_inspect", {}));
    assert.equal(stillEmpty.error.code, "not_loaded");

    await second.call("animator_open", { content: orbitRon });
    await second.call("animator_apply", { base_revision: 0, command: keyframe("upper_arm.L", 0.25, 0.5) });
    assert.equal(second.revision(), 1);
    assert.equal(first.revision(), 0);
  } finally {
    await first.close();
    await second.close();
  }
});

// One v1 image rig with a 2x2 source region inside a 4x4 texture, so the
// convert command's alpha must match the region and not the whole image.
const IMAGE_RON = `(
  schema_version: 1,
  name: "image_rig",
  units: (pixels_per_unit: 1.0),
  skeleton: (nodes: [(
    id: "root", name: "Root", parent: None,
    rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
    local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
    length: None,
  )]),
  slots: [(
    id: "body", name: "Body", bone: "root", layer: "base",
    default_attachment: Some("body_image"), draw_order: 0,
  )],
  skins: [(
    id: "default", name: "Default", slots: [(
      slot: "body",
      attachments: [(
        id: "body_image", name: "Hero Body",
        pivot: (offset: (x: 0.25, y: -0.5), rotation_rad: 0.125),
        kind: (kind: "image", asset: "hero_body", region: Some((0, 0, 2, 2)), size: (x: 2.0, y: 2.0)),
      )],
    )],
  )],
  default_skin: "default",
  layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
)`;

test("standalone convert_image_attachment_to_mesh accepts explicit alpha", async () => {
  const tools = await createStandalone();
  try {
    assert.equal(envelope(await tools.call("animator_open", { content: IMAGE_RON })).ok, true);
    const attachment = async () =>
      envelope(await tools.call("animator_inspect", { mode: "snapshot" }))
        .document.skins[0].slots[0].attachments[0];
    assert.equal((await attachment()).kind.kind, "image");

    // Explicit coverage is the only alpha input: no bound texture is needed.
    const converted = envelope(await tools.call("animator_apply", {
      base_revision: 0,
      command: {
        type: "convert_image_attachment_to_mesh",
        slot: "body",
        attachment: "body_image",
        alpha: { width: 2, height: 2, coverage: [1, 1, 1, 1], threshold: 0.5, grid_step: 1 },
      },
    }));
    assert.equal(converted.ok, true);
    assert.equal(converted.revision, 1);
    const mesh = await attachment();
    assert.equal(mesh.kind.kind, "mesh");
    assert.equal(mesh.kind.asset, "hero_body");
    assert.ok(mesh.kind.vertices.length > 0 && mesh.kind.triangles.length > 0);
    assert.equal(
      envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document.schema_version,
      2,
    );

    // Undo restores the image attachment and its v1 schema in one step.
    assert.equal(envelope(await tools.call("animator_undo", { base_revision: 1 })).ok, true);
    assert.equal((await attachment()).kind.kind, "image");
    assert.equal(
      envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document.schema_version,
      1,
    );

    // An empty mask and alpha that does not match the source region both fail
    // atomically, leaving revision, schema and the attachment untouched. Undo
    // itself advances the revision, so the base comes from the surface.
    const base = tools.revision();
    for (const [label, alpha, pattern] of [
      ["empty mask", { width: 2, height: 2, coverage: [0, 0, 0, 0] }, /no solid pixel/i],
      ["wrong region", { width: 4, height: 4, coverage: Array(16).fill(1) }, /alpha mask is 4x4 .* 2x2/i],
    ]) {
      const failed = envelope(await tools.call("animator_apply", {
        base_revision: base,
        command: { type: "convert_image_attachment_to_mesh", slot: "body", attachment: "body_image", alpha },
      }));
      assert.equal(failed.ok, false, label);
      assert.match(failed.error.message, pattern, label);
      assert.equal(failed.revision, base, label);
      assert.equal(tools.revision(), base, label);
      assert.equal((await attachment()).kind.kind, "image", label);
    }
    // Neither rejection wrote a history entry: the undo stack is still empty.
    const noUndo = envelope(await tools.call("animator_undo", { base_revision: base }));
    assert.equal(noUndo.error.message, "nothing to undo");
  } finally {
    await tools.close();
  }
});

// Mesh triangle diagnostics reach the same `animator_analyze` surface through
// the committed WebAssembly module. One two-triangle mesh quad is evaluated
// against healthy, folded, flattened and globally mirrored clips.
describe("standalone mesh triangle diagnostics", () => {
  const MESH_RON = `(
    schema_version: 2,
    name: "mesh_triangle_mcp",
    units: (pixels_per_unit: 1.0),
    skeleton: (nodes: [(
        id: "root",
        name: "Root",
        parent: None,
        rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        length: None,
    )]),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("skin"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "skin",
                name: "Skin",
                pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                kind: (
                    kind: "mesh",
                    asset: "hero",
                    region: None,
                    vertices: [
                        (x: 0.0, y: 0.0),
                        (x: 1.0, y: 0.0),
                        (x: 0.0, y: 1.0),
                        (x: 1.0, y: 1.0),
                    ],
                    uvs: [
                        (x: 0.0, y: 0.0),
                        (x: 1.0, y: 0.0),
                        (x: 0.0, y: 1.0),
                        (x: 1.0, y: 1.0),
                    ],
                    triangles: [[0, 1, 2], [1, 3, 2]],
                    bone_influences: [],
                ),
            )],
        )],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    clips: [
        (id: "healthy", name: "Healthy", duration_s: 1.0, looping: false),
        (
            id: "fold",
            name: "Fold",
            duration_s: 1.0,
            looping: false,
            mesh_deform_tracks: [(
                attachment: "skin",
                geometry: (
                    vertices: [
                        (x: 0.0, y: 0.0),
                        (x: 1.0, y: 0.0),
                        (x: 0.0, y: 1.0),
                        (x: 1.0, y: 1.0),
                    ],
                    triangles: [(0, 1, 2), (1, 3, 2)],
                ),
                keys: [
                    (time_s: 0.0, offsets: []),
                    (time_s: 1.0, offsets: [(vertex: 2, offset: (x: 0.0, y: -2.0))]),
                ],
            )],
        ),
        (
            id: "flatten",
            name: "Flatten",
            duration_s: 1.0,
            looping: false,
            transform_tracks: [(
                node: "root",
                scale: [
                    (time_s: 0.0, value: (x: 1.0, y: 1.0)),
                    (time_s: 1.0, value: (x: 1.0, y: 0.0)),
                ],
            )],
        ),
        (
            id: "mirror",
            name: "Mirror",
            duration_s: 1.0,
            looping: false,
            transform_tracks: [(
                node: "root",
                scale: [(time_s: 0.0, value: (x: -1.0, y: 1.0))],
            )],
        ),
    ],
)`;

  let tools;
  before(async () => {
    tools = await createStandalone();
    const opened = envelope(await tools.call("animator_open", { content: MESH_RON }));
    assert.equal(opened.ok, true);
  });
  after(async () => {
    await tools.close();
  });

  test("a healthy mesh reports no defects in the summary", async () => {
    const result = await tools.call("animator_analyze", {
      clip: "healthy",
      skin: "default",
      sample_count: 3,
      target: "mesh",
    });
    assert.equal(result.isError, false);
    const body = envelope(result);
    assert.deepEqual(Object.keys(body), ["ok", "revision", "summary"]);
    assert.equal(body.summary.clip, "healthy");
    assert.equal(body.summary.sample_count, 3);
    assert.equal(body.summary.triangle_evaluations, 6);
    assert.equal(body.summary.skipped_triangles, 0);
    assert.equal(body.summary.collapsed_evaluations, 0);
    assert.equal(body.summary.inverted_evaluations, 0);
    assert.equal(body.summary.slot_count, 1);
    assert.equal(body.summary.triangle_count, 2);
    assert.equal(body.summary.mirrored_slot_count, 0);
    assert.equal(body.summary.issue_count, 0);
    assert.equal(body.summary.issues_truncated, false);
  });

  test("a local fold is an inverted triangle at a bounded timestamp and index", async () => {
    const body = envelope(
      await tools.call("animator_analyze", {
        clip: "fold",
        skin: "default",
        sample_count: 2,
        target: "mesh",
        mode: "full",
      }),
    );
    assert.deepEqual(Object.keys(body), ["ok", "report", "revision"]);
    const report = body.report;
    assert.equal(report.triangle_evaluations, 4);
    assert.equal(report.inverted_evaluations, 1);
    assert.equal(report.collapsed_evaluations, 0);
    assert.equal(report.truncated, false);
    assert.equal(report.issues.length, 1);
    assert.deepEqual(
      {
        kind: report.issues[0].kind,
        triangle: report.issues[0].triangle,
        slot: report.issues[0].slot,
        attachment: report.issues[0].attachment,
        time_s: report.issues[0].time_s,
      },
      { kind: "inverted", triangle: 0, slot: "body", attachment: "skin", time_s: 1 },
    );
    assert.ok(report.issues[0].signed_area_units2 < 0);
    assert.equal(report.slots[0].mirrored, false);
  });

  test("a flattened deform is a collapsed triangle with a complete count", async () => {
    const summary = envelope(
      await tools.call("animator_analyze", {
        clip: "flatten",
        skin: "default",
        sample_count: 2,
        target: "mesh",
      }),
    );
    assert.equal(summary.summary.collapsed_evaluations, 2);
    assert.equal(summary.summary.inverted_evaluations, 0);
    assert.equal(summary.summary.issue_count, 2);
    assert.equal(summary.summary.issues_truncated, false);
    assert.equal(summary.summary.orientation_undefined_samples, 1);
  });

  test("a global mirror stays healthy and is reported as mirrored", async () => {
    const body = envelope(
      await tools.call("animator_analyze", {
        clip: "mirror",
        skin: "default",
        sample_count: 2,
        target: "mesh",
        mode: "full",
      }),
    );
    assert.equal(body.report.inverted_evaluations, 0);
    assert.equal(body.report.collapsed_evaluations, 0);
    assert.deepEqual(body.report.issues, []);
    assert.equal(body.report.slots[0].mirrored, true);
  });

  test("invalid input fails with a structured mesh error and leaves the store read-only", async () => {
    const before = await tools.call("animator_inspect", { mode: "snapshot" });
    const revision = tools.revision();
    const call = async (args) => envelope(await tools.call("animator_analyze", args));

    const counts = await call({ clip: "healthy", skin: "default", sample_count: 600, target: "mesh" });
    assert.equal(counts.error.code, "mesh_error");
    assert.equal(counts.error.kind, "invalid_sample_count");
    assert.deepEqual([counts.error.min_samples, counts.error.max_samples], [1, 512]);

    const unknown = await call({ clip: "missing", skin: "default", sample_count: 2, target: "mesh" });
    assert.equal(unknown.error.code, "mesh_error");
    assert.equal(unknown.error.kind, "unknown_clip");

    const badThreshold = await call({
      clip: "healthy",
      skin: "default",
      sample_count: 2,
      target: "mesh",
      thresholds: { min_area_ratio: -1 },
    });
    assert.equal(badThreshold.error.code, "mesh_error");
    assert.equal(badThreshold.error.kind, "invalid_threshold");

    const motionOnly = await call({
      clip: "healthy",
      skin: "default",
      sample_count: 2,
      target: "mesh",
      contact_windows: [],
    });
    assert.equal(motionOnly.error.code, "invalid_argument");
    assert.match(motionOnly.error.message, /contact_windows applies only to target "motion"/);

    const badTarget = await call({ clip: "healthy", skin: "default", sample_count: 2, target: "soft" });
    assert.equal(badTarget.error.code, "parse_error");
    assert.match(badTarget.error.message, /unknown variant `soft`, expected `motion`, `mesh` or `pose`/);

    const stale = await call({ clip: "healthy", skin: "default", sample_count: 2, target: "mesh", base_revision: 9 });
    assert.equal(stale.error.code, "stale_revision");
    assert.deepEqual([stale.error.expected, stale.error.actual], [9, revision]);

    assert.deepEqual(await tools.call("animator_inspect", { mode: "snapshot" }), before);
    assert.equal(tools.revision(), revision);

    // A diagnosis after an edit keeps the revision and history intact.
    const applied = envelope(
      await tools.call("animator_apply", {
        base_revision: revision,
        command: {
          type: "set_keyframe",
          clip: "healthy",
          node: "root",
          channel: "rotation",
          time_s: 0.5,
          value: 0.25,
          interpolation: { mode: "linear" },
        },
      }),
    );
    assert.equal(applied.ok, true);
    const afterEdit = await tools.call("animator_inspect", { mode: "snapshot" });
    const readOnly = await call({ clip: "healthy", skin: "default", sample_count: 2, target: "mesh", base_revision: tools.revision() });
    assert.equal(readOnly.ok, true);
    assert.equal(readOnly.revision, tools.revision());
    assert.deepEqual(await tools.call("animator_inspect", { mode: "snapshot" }), afterEdit);
  });
});
