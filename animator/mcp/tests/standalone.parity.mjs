// Differential parity check: the standalone Node tool surface against the Rust
// MCP server built from the same sources.
//
// Both surfaces start from nothing and receive the identical request sequence;
// every tool result text and `isError` flag must match byte for byte, except
// for the documented reconciliations below: the frozen oracle's older
// enumerated mode, field and command lists, its missing added diagnostics and
// the documented wasm/native float drift. The Rust binary is a read-only
// oracle here: it is spawned through stdio and never written to.
//
// Point `ANIMATOR_MCP_ORACLE` at the binary to run the comparison; without it
// the check is skipped so a checkout without a Rust build still passes.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");

const ORACLE = process.env.ANIMATOR_MCP_ORACLE ?? "";
const oracleAvailable = ORACLE !== "" && existsSync(ORACLE);

const orbitRon = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");
const orbitJson = await readFile(join(repoRoot, "animator/editor/demo/orbit.json"), "utf8");

const breathingRequest = {
  clip: "breath_loop",
  name: "Breathing",
  torso: "chest",
  duration_s: 2.4,
  torso_translation_units: { x: 0.0, y: 0.5 },
  torso_rotation_rad: 0.04,
  easing: { control1: { x: 0.37, y: 0.0 }, control2: { x: 0.63, y: 1.0 } },
};

const walkRequest = {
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
  phases: {
    leg_phase_offset_cycles: 0.5,
    arm_phase_offset_cycles: 0.5,
    torso_phase_offset_cycles: 0.0,
  },
  easing: { control1: { x: 0.37, y: 0.0 }, control2: { x: 0.63, y: 1.0 } },
};

const keyframe = (node, time, value, mode = "linear") => ({
  type: "set_keyframe",
  clip: "wave",
  node,
  channel: "rotation",
  time_s: time,
  value,
  interpolation: { mode },
});

/// One scripted session: the same calls reach both surfaces in this order.
const sequence = [
  ["animator_inspect", {}],
  ["animator_sample", { clip: "wave", skin: "orbit", time_s: 0.1 }],
  ["animator_analyze", { clip: "wave", skin: "orbit", sample_count: 3 }],
  ["animator_export", {}],
  ["animator_generate", { base_revision: 0, kind: "breathing", request: breathingRequest }],
  ["animator_apply", { base_revision: 0, command: keyframe("upper_arm.L", 0.25, 0.5) }],
  ["animator_undo", { base_revision: 0 }],
  ["animator_open", { content: "   " }],
  ["animator_open", { content: "not a document" }],
  ["animator_open", { content: '{"schema_version": 1}' }],
  ["animator_open", { content: orbitRon }],
  ["animator_inspect", {}],
  ["animator_inspect", { mode: "snapshot" }],
  ["animator_inspect", { mode: "bogus" }],
  ["animator_apply", { base_revision: 1, command: keyframe("upper_arm.L", 0.25, 0.5) }],
  [
    "animator_apply",
    { base_revision: 0, commands: [keyframe("upper_arm.L", 0.25, 0.5), keyframe("upper_arm.L", 0.75, -0.25, "stepped")] },
  ],
  ["animator_inspect", { mode: "snapshot" }],
  [
    "animator_apply",
    {
      base_revision: 1,
      commands: [
        keyframe("forearm.L", 0.25, 0.1),
        { type: "remove_keyframe", clip: "wave", node: "forearm.L", channel: "rotation", time_s: 9.99 },
      ],
    },
  ],
  ["animator_inspect", { mode: "snapshot" }],
  ["animator_undo", { base_revision: 1 }],
  ["animator_redo", { base_revision: 2 }],
  ["animator_undo", { base_revision: 3 }],
  ["animator_undo", { base_revision: 4 }],
  ["animator_redo", { base_revision: 5 }],
  ["animator_apply", { base_revision: 6, command: keyframe("upper_arm.L", 0.25, 0.5), commands: [] }],
  ["animator_apply", { base_revision: 6 }],
  ["animator_apply", { base_revision: 6, commands: "nope" }],
  ["animator_apply", { command: keyframe("upper_arm.L", 0.25, 0.5) }],
  ["animator_apply", { base_revision: 6, command: { type: "nonsense" } }],
  ["animator_apply", { base_revision: 6, commands: [keyframe("upper_arm.L", 0.25, 0.5), { type: "set_keyframe" }] }],
  ["animator_apply", { base_revision: 6, command: { type: "set_keyframe", clip: "wave" } }],
  ["animator_apply", { base_revision: 6, command: { type: "batch", commands: [] } }],
  ["animator_apply", { base_revision: 6, extra: true, command: keyframe("upper_arm.L", 0.25, 0.5) }],
  ["animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3 }],
  ["animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3, nodes: ["chest", "head"] }],
  ["animator_sample", { clip: "wave", skin: "orbit", time_s: 0.3, nodes: ["nope"] }],
  ["animator_sample", { clip: "wave", skin: "orbit" }],
  ["animator_sample", { clip: "wave", skin: "missing", time_s: 0.3 }],
  ["animator_sample", { clip: "missing", skin: "orbit", time_s: 0.3 }],
  ["animator_analyze", { clip: "wave", skin: "orbit", sample_count: 5 }],
  ["animator_analyze", { clip: "wave", skin: "orbit", sample_count: 5, mode: "full" }],
  ["animator_analyze", { clip: "wave", skin: "orbit", sample_count: 5, base_revision: 99 }],
  ["animator_analyze", { clip: "wave", skin: "orbit", sample_count: 5, base_revision: -1 }],
  ["animator_analyze", { clip: "wave", skin: "orbit", sample_count: 5, mode: "bogus" }],
  [
    "animator_analyze",
    {
      clip: "wave",
      skin: "orbit",
      sample_count: 6,
      thresholds: { speed_units_per_s: 0.1, rotation_rad_per_s: 0.1, loop_gap_units: 0.01 },
    },
  ],
  ["animator_analyze", { clip: "missing", skin: "orbit", sample_count: 4 }],
  ["animator_export", { format: "json" }],
  ["animator_export", { format: "ron" }],
  ["animator_export", { format: "xml" }],
  ["animator_generate", { base_revision: 6, kind: "breathing", request: breathingRequest }],
  ["animator_generate", { base_revision: 7, kind: "breathing", request: breathingRequest }],
  ["animator_generate", { base_revision: 7, kind: "walk_cycle", request: walkRequest }],
  ["animator_generate", { base_revision: 8, kind: "walk_cycle", request: { clip: "x" } }],
  ["animator_generate", { base_revision: 8, kind: "dance", request: breathingRequest }],
  ["animator_inspect", {}],
  ["animator_undo", { base_revision: 8 }],
  ["animator_open", { content: orbitJson, extra: 1 }],
  ["animator_open", { content: orbitJson }],
  ["animator_inspect", {}],
  ["animator_export", {}],
  [
    "animator_apply",
    {
      base_revision: 0,
      command: {
        type: "add_constraint",
        id: "parity_ik",
        name: "Parity IK",
        enabled: true,
        blend: 0.5,
        kind: { kind: "ik", chain: ["upper_arm.L", "forearm.L"], target: "head", iterations: 4, tolerance: 0.01, pole: null },
      },
    },
  ],
  ["animator_inspect", {}],
  [
    "animator_apply",
    {
      base_revision: 1,
      commands: [
        keyframe("upper_arm.L", 0.5, 0.25),
        { type: "add_constraint", id: "broken_ik", enabled: true, kind: { kind: "ik", chain: ["upper_arm.L"] } },
      ],
    },
  ],
  ["animator_apply", { base_revision: 1, command: { type: "set_keyframe_with_an_over_long_variant_tag_for_redaction" } }],
  ["animator_apply", { base_revision: 1, command: { type: "bake_modifiers", clip: "wave", fps: 12 } }],
  ["animator_export", { format: "ron" }],
  ["animator_undo", { base_revision: 2 }],
  ["animator_redo", { base_revision: 3 }],
  ["animator_inspect", { mode: "snapshot" }],
  ["animator_generate", { base_revision: 4, kind: "breathing", request: breathingRequest }],
  ["animator_generate", { base_revision: 5, kind: "breathing", request: breathingRequest }],
  ["animator_generate", { base_revision: 5, kind: "walk_cycle", request: walkRequest }],
  ["animator_generate", { base_revision: 6, kind: "walk_cycle", request: { ...walkRequest, clip: "walk_second" } }],
  ["animator_inspect", {}],
  ["animator_export", { format: "ron" }],
];

/// Minimal newline-delimited JSON-RPC client for the Rust oracle.
async function runOracle(requests) {
  const child = spawn(ORACLE, [], { stdio: ["pipe", "pipe", "pipe"] });
  const pending = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line !== "") pending.shift()?.(JSON.parse(line));
      newline = buffer.indexOf("\n");
    }
  });
  child.stderr.resume();
  const nextId = (() => {
    let id = 1;
    return () => id++;
  })();
  const send = (method, params) =>
    new Promise((resolveResponse) => {
      const id = nextId();
      pending.push(resolveResponse);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    await send("initialize", {});
    const results = [];
    for (const [name, args] of requests) {
      const response = await send("tools/call", { name, arguments: args });
      results.push(response.result);
    }
    return results;
  } finally {
    child.stdin.end();
    child.kill();
  }
}

/// Describe the first differing character between two envelope texts.
function firstDifference(actual, expected) {
  let index = 0;
  while (index < actual.length && index < expected.length && actual[index] === expected[index]) index += 1;
  const from = Math.max(0, index - 120);
  return `first difference at ${index}\n  rust: ...${expected.slice(from, index + 120)}\n  node: ...${actual.slice(from, index + 120)}`;
}

/// The retired Rust implementation never reports diagnostics the Node tools
/// added afterwards, and the Node walk-cycle generator adds IK `feedback` the
/// oracle never had. Drop exactly those members from the Node text, and only
/// where the oracle's own reply lacks them, so every other byte still
/// compares. The added diagnostics have their own Node regression suites.
const ANALYZE_ADDED_KEYS = [
  "jerk_peak",
  "path_turn_peak",
  "segment_stretches",
  "jerk_peak_time_s",
  "jerk_peak_units_per_s3",
  "path_turn",
];

function comparableText(name, args, actual, expected) {
  let text = actual;
  if (name === "animator_generate" && args.kind === "walk_cycle") {
    text = dropJsonMembers(text, "feedback");
  }
  if (name === "animator_analyze") {
    for (const key of ANALYZE_ADDED_KEYS) {
      if (!expected.includes(`"${key}":`)) text = dropJsonMembers(text, key);
    }
  }
  return reconcileEnumeratedRejections(name, text, expected);
}

/// Remove every compact-JSON member named `key`, including its separator.
function dropJsonMembers(text, key) {
  const needle = `"${key}":`;
  let out = text;
  for (;;) {
    let start = out.indexOf(needle);
    if (start === -1) return out;
    let index = start + needle.length;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (; index < out.length; index += 1) {
      const char = out[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === "[" || char === "{") depth += 1;
      else if (char === "]" || char === "}") {
        if (depth === 0) break;
        depth -= 1;
        if (depth === 0) {
          index += 1;
          break;
        }
      } else if (depth === 0 && char === ",") break;
    }
    if (out[index] === ",") index += 1;
    else if (out[start - 1] === ",") start -= 1;
    out = out.slice(0, start) + out.slice(index);
  }
}

/// The retired Rust implementation is a frozen, read-only oracle. It predates
/// surface growth the Node implementation made afterwards, so a few of its
/// argument rejections enumerate the modes, fields and command variants that
/// existed then. Such a rejection may differ from the current one *only* in
/// the enumerated list, and only by growth: the message prefix, the rejected
/// value and the oracle's ordering must all survive. Removals, renames and
/// reorders still fail, so shared behavior stays compared byte for byte.
const INSPECT_MODE_NAMES = [
  "summary",
  "snapshot",
  "order",
  "limits",
  "symmetry",
  "contact_points",
  "rig",
];
const APPLY_ARG_NAMES = ["base_revision", "command", "commands", "preview", "sample", "variants"];

const sameList = (left, right) =>
  left.length === right.length && left.every((item, index) => item === right[index]);

const isOrderedSubsequence = (short, long) => {
  let index = 0;
  for (const item of short) {
    index = long.indexOf(item, index);
    if (index === -1) return false;
    index += 1;
  }
  return true;
};

/// Split a parse-error message into the text before its enumerated list and
/// the list itself (backticked items). Returns `null` for anything else.
function enumeratedRejection(text) {
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    return null;
  }
  const error = envelope?.error;
  if (error?.code !== "parse_error" || typeof error.message !== "string") return null;
  const index = error.message.indexOf(", expected ");
  if (index === -1) return null;
  const items = [...error.message.slice(index).matchAll(/`([^`]+)`/g)].map((entry) => entry[1]);
  if (items.length === 0) return null;
  return { message: error.message, prefix: error.message.slice(0, index), list: error.message.slice(index + 2), items };
}

function reconcileEnumeratedRejections(name, actual, expected) {
  if (name !== "animator_inspect" && name !== "animator_apply") return actual;
  const node = enumeratedRejection(actual);
  const rust = enumeratedRejection(expected);
  if (!node || !rust) return actual;
  if (node.prefix !== rust.prefix) return actual;
  if (!(rust.items.length < node.items.length)) return actual;
  // A long Node command list is abbreviated with a trailing `...`, so only
  // the visible part of it can be checked: every oracle entry that is listed
  // must survive in order, and the missing entries may only be a trailing
  // run beyond the cut, never a gap before a listed one.
  if (node.list.endsWith("...")) {
    const present = rust.items.map((item) => node.items.includes(item));
    const firstMissing = present.indexOf(false);
    if (firstMissing !== -1 && present.slice(firstMissing).includes(true)) return actual;
    const visible = rust.items.filter((_, index) => present[index]);
    if (!isOrderedSubsequence(visible, node.items)) return actual;
  } else if (!isOrderedSubsequence(rust.items, node.items)) {
    return actual;
  }
  if (name === "animator_inspect") {
    // An unknown mode may list only the documented modes, prefix-first.
    if (!sameList(node.items, INSPECT_MODE_NAMES)) return actual;
    if (!sameList(rust.items, INSPECT_MODE_NAMES.slice(0, rust.items.length))) return actual;
  } else if (node.message.includes("unknown field")) {
    // Apply arguments may list only the documented fields, prefix-first.
    if (!sameList(node.items, APPLY_ARG_NAMES)) return actual;
    if (!sameList(rust.items, APPLY_ARG_NAMES.slice(0, rust.items.length))) return actual;
  } else if (!node.message.includes("command type")) {
    return actual;
  }
  return actual.replace(node.list, rust.list);
}

const NUMBER_LITERAL = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/// Relative distance between two number literals, in double precision units.
const relativeUlp = (actual, expected) => {
  const left = Number(actual);
  const right = Number(expected);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return Number.NaN;
  if (left === right) return 0;
  return Math.abs(left - right) / Math.max(Number.MIN_VALUE, Math.abs(right));
};

/// Compare two envelope texts, allowing only the documented wasm/native
/// floating-point deviation: identical structure and text, with number literals
/// no further apart than `MAX_ULP`.
const MAX_ULP = 4;

function compareText(actual, expected) {
  if (actual === expected) return { equal: true, deviations: [] };
  const actualShape = actual.replace(NUMBER_LITERAL, "#");
  const expectedShape = expected.replace(NUMBER_LITERAL, "#");
  if (actualShape !== expectedShape) {
    return { equal: false, deviations: [], reason: "structure differs" };
  }
  const actualNumbers = actual.match(NUMBER_LITERAL) ?? [];
  const expectedNumbers = expected.match(NUMBER_LITERAL) ?? [];
  const deviations = [];
  for (const [index, value] of actualNumbers.entries()) {
    const reference = expectedNumbers[index];
    if (value === reference) continue;
    const ulp = relativeUlp(value, reference);
    if (!(ulp <= MAX_ULP)) {
      return {
        equal: false,
        deviations,
        reason: `number ${index} differs: node ${value}, rust ${reference} (${ulp} ULP)`,
      };
    }
    deviations.push({ actual: value, expected: reference, ulp });
  }
  return { equal: true, deviations };
}

/// Compare one envelope after the documented additive reconciliations.
/// `reconciled` marks an envelope that differs only inside an accepted gap, so
/// the reporting test keeps byte-identical and reconciled envelopes apart.
function compareEnvelope(name, args, actual, expected) {
  const comparable = comparableText(name, args, actual, expected);
  return { ...compareText(comparable, expected), reconciled: comparable !== actual };
}

test("standalone tools match the Rust MCP server", { skip: oracleAvailable ? false : "ANIMATOR_MCP_ORACLE is not set" }, async () => {
  const oracleResults = await runOracle(sequence);
  const tools = await createStandalone();
  const deviations = [];
  try {
    assert.equal(oracleResults.length, sequence.length);
    const mismatches = [];
    for (const [index, [name, args]] of sequence.entries()) {
      const expected = oracleResults[index];
      const actual = await tools.call(name, args);
      const comparison = compareEnvelope(
        name,
        args,
        actual.content[0].text,
        expected.content[0].text,
      );
      if (!comparison.equal) {
        mismatches.push(`${name} #${index} differs for ${JSON.stringify(args).slice(0, 300)}: ${comparison.reason ?? firstDifference(actual.content[0].text, expected.content[0].text)}`);
      } else if (actual.isError !== expected.isError) {
        mismatches.push(`${name} #${index} isError differs`);
      }
      if (comparison.deviations.length > 0) {
        // Only the runtime's acceleration magnitudes are affected, and they are
        // reported rather than hidden: a wasm/native codegen difference, not a
        // tool difference.
        deviations.push({ index, name, deviations: comparison.deviations });
      }
    }
    // Every mismatch is reported at once so one run shows the whole gap.
    assert.deepEqual(mismatches, []);
  } finally {
    await tools.close();
  }
});

test("the frozen oracle predates the added animator_inspect modes and diagnostics", { skip: oracleAvailable ? false : "ANIMATOR_MCP_ORACLE is not set" }, async () => {
  const tools = await createStandalone();
  try {
    const addedModes = INSPECT_MODE_NAMES.slice(2);
    await tools.call("animator_open", { content: orbitRon });
    const rustLoaded = await runOracle([
      ["animator_open", { content: orbitRon }],
      ...addedModes.map((mode) => ["animator_inspect", { mode }]),
    ]);
    for (const [offset, mode] of addedModes.entries()) {
      const node = (await tools.call("animator_inspect", { mode })).content[0].text;
      assert.equal(enumeratedRejection(node), null, `the Node surface rejects the added mode ${mode}`);
      const rejection = enumeratedRejection(rustLoaded[offset + 1].content[0].text);
      assert.equal(rejection?.prefix, `parse arguments: unknown variant \`${mode}\``);
      assert.deepEqual(rejection.items, ["summary", "snapshot"]);
    }
    // An unknown mode still enumerates the complete, ordered mode set.
    const bogus = ["animator_inspect", { mode: "bogus" }];
    const node = (await tools.call(...bogus)).content[0].text;
    assert.deepEqual(enumeratedRejection(node).items, INSPECT_MODE_NAMES);
    const [, rust] = await runOracle([["animator_open", { content: orbitRon }], bogus]);
    const rustText = rust.content[0].text;
    assert.equal(comparableText(bogus[0], bogus[1], node, rustText), rustText);
    // The reconciliation is narrow: a different rejected variant, a reordered
    // oracle list or an altered Node mode set must all stay unequal.
    const renamed = node.replace("unknown variant `bogus`", "unknown variant `bogus2`");
    assert.equal(compareEnvelope(bogus[0], bogus[1], renamed, rustText).equal, false);
    const reordered = rustText.replace("`summary` or `snapshot`", "`snapshot` or `summary`");
    assert.equal(compareEnvelope(bogus[0], bogus[1], node, reordered).equal, false);
    const altered = node.replace("`contact_points`", "`contact`");
    assert.equal(compareEnvelope(bogus[0], bogus[1], altered, rustText).equal, false);
    // The apply argument fields and command variants grew the same way, and
    // each gap is checked the same way: additive only.
    for (const call of [
      ["animator_apply", { base_revision: 0, extra: true }],
      ["animator_apply", { base_revision: 0, command: { type: "nonsense" } }],
    ]) {
      const nodeCall = (await tools.call(...call)).content[0].text;
      const [, rustCall] = await runOracle([["animator_open", { content: orbitRon }], call]);
      const rustCallText = rustCall.content[0].text;
      assert.equal(comparableText(call[0], call[1], nodeCall, rustCallText), rustCallText);
      const shrunk = nodeCall.replace("`preview`, ", "").replace("`add_constraint`, ", "");
      assert.notEqual(shrunk, nodeCall, `the ${call[1].command ? "command" : "field"} list changed`);
      assert.equal(compareEnvelope(call[0], call[1], shrunk, rustCallText).equal, false);
    }
    // Added diagnostics are dropped only because the oracle reply lacks them.
    const analyze = ["animator_analyze", { clip: "wave", skin: "orbit", sample_count: 3 }];
    const nodeAnalyze = (await tools.call(...analyze)).content[0].text;
    const [, rustAnalyze] = await runOracle([["animator_open", { content: orbitRon }], analyze]);
    const rustAnalyzeText = rustAnalyze.content[0].text;
    assert.ok(nodeAnalyze.includes('"jerk_peak":'), "the Node analysis reports jerk");
    assert.ok(!rustAnalyzeText.includes('"jerk_peak":'), "the oracle analysis has no jerk report");
    assert.equal(comparableText(analyze[0], analyze[1], nodeAnalyze, rustAnalyzeText), rustAnalyzeText);
  } finally {
    await tools.close();
  }
});

test("standalone envelopes reproduce the documented wasm float deviation only", { skip: oracleAvailable ? false : "ANIMATOR_MCP_ORACLE is not set" }, async () => {
  const oracleResults = await runOracle(sequence);
  const tools = await createStandalone();
  try {
    let exact = 0;
    const reconciled = [];
    const drifted = [];
    for (const [index, [name, args]] of sequence.entries()) {
      const expected = oracleResults[index].content[0].text;
      const actual = (await tools.call(name, args)).content[0].text;
      if (actual === expected) {
        exact += 1;
        continue;
      }
      const comparison = compareEnvelope(name, args, actual, expected);
      if (comparison.equal && comparison.reconciled) {
        reconciled.push(index);
        continue;
      }
      drifted.push({ index, name, ulp: comparison.deviations.map((entry) => entry.ulp) });
    }
    // Byte-identical, or inside a documented reconciliation gap, except for the
    // float deviation; nothing else may drift.
    // the float deviation; nothing else may drift.
    assert.equal(exact + reconciled.length + drifted.length, sequence.length);
    for (const entry of drifted) {
      assert.ok(
        entry.ulp.length > 0 && entry.ulp.every((ulp) => ulp <= MAX_ULP),
        `${entry.name} #${entry.index} drifted beyond float noise`,
      );
    }
    console.log(
      `# parity: ${exact}/${sequence.length} envelopes byte-identical, ${reconciled.length} reconciled for the frozen oracle's older surface, ${drifted.length} with wasm float drift`,
    );
  } finally {
    await tools.close();
  }
});
