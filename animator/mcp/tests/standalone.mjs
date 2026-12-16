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

  test("advertises the nine standalone tool names in server order", () => {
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
      [{ content: orbitJson.replace(/"schema_version":\s*\d+/, '"schema_version": 9') }, /UnsupportedVersion/],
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
    assert.match(envelope(bad).error.message, /parse arguments: unknown variant `nope`, expected `summary` or `snapshot`/);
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
        '`rotation_rad_per_s`, `ground_y_units`, `ground_nodes`"}}',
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
      "parse arguments: unknown field `nope`, expected one of `node`, `start_s`, `end_s`, `max_slide_units`",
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
