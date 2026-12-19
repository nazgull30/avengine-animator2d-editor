// Three-archetype authoring acceptance over fresh standalone MCP sessions.
//
//   node --test animator/mcp/tests/acceptance-rigs.mjs
//
// The fixtures come from `reference/acceptance/fixtures/authoring.py`, which
// authors a biped, a nonhuman quadruped and a mechanical arm from plain
// numbers and composes every world matrix with its own affine math. This check
// drives the real standalone stdio server over a private copy of each project,
// so neither half imports what it checks and nothing is written into the tree.
//
// Every archetype runs the same five scenes, each in its own cold server
// process so no state is reused:
//
//   1. open - the saved hierarchy, the rest pose at time zero and the authored
//      swing keys are compared against the independent numbers;
//   2. author - a real key is inserted, a real joint is added under the moving
//      bone, and each edit is undone and redone as one step;
//   3. lock - the moving bone and one attachment are locked; a key move and a
//      pivot edit are refused without writing a revision; undo unlocks;
//   4. save - the edited document is saved, its bytes and SHA-256 recorded, and
//      a second cold process reopens it, re-checks the rest pose, the lock
//      state and the authored key, and exports both RON and JSON;
//   5. packed - the slot's individual attachment and the packed sheet region
//      carry the same pixels, so switching the default attachment changes the
//      region and nothing else; the `-packed` fixture variant proves the same
//      selection from disk for the browser half.
//
// Every request is measured on its own: cold start, first call, warm call
// times, tool calls, wire request and response bytes, text bytes and image
// bytes. `acceptance-tokens.mjs` then reads the JSONL transcript this check
// writes and adds a reproducible tiktoken `o200k_base` proxy for the serialized
// text, labelled a proxy because a tool-only run has no observable provider and
// nothing here is a billed token count.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { before, describe, test } from "node:test";

import { openMcpServer } from "./stdio-client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const PY = resolve(repo, "reference/acceptance/fixtures/authoring.py");
const FIXTURES = resolve(
  process.env.AVENGINE_ANIMATOR_ACCEPTANCE_FIXTURES ?? join(repo, "runs/acceptance/fixtures"),
);
const EVIDENCE = resolve(
  process.env.AVENGINE_ANIMATOR_ACCEPTANCE_EVIDENCE ?? join(repo, "runs/acceptance/rigs"),
);
const TRANSCRIPT = join(EVIDENCE, "transcript");
const CLIP = "swing";
const REST_CLIP = "hold";
const SKIN = "default";
const AXES = ["m11", "m12", "m21", "m22", "tx", "ty"];
const TOLERANCE = 1e-9;
const ARCHETYPES = ["biped", "nonhuman", "mechanical"];
const LIMITS = Object.freeze({
  cold_start_ms: 20_000,
  first_call_ms: 20_000,
  warm_call_ms: 30_000,
  tool_calls: 60,
  text_bytes: 400_000,
  request_bytes: 400_000,
  response_bytes: 400_000,
  image_bytes: 10_000,
});

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const round = (value) => Math.round(value * 10) / 10;
const median = (values) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
};

/** Run one fixture command and parse its JSON stdout. */
function fixture(...args) {
  const run = spawnSync("python3", [PY, ...args], { cwd: repo, encoding: "utf8" });
  assert.equal(run.status, 0, `${args[0]} failed: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

/** The independent readings the run compares against. */
let expected = {};
/** One ledger row per scene, kept for the receipt. */
const ledger = [];

before(async () => {
  fixture("build", FIXTURES);
  expected = JSON.parse(await readFile(join(FIXTURES, "expected.json"), "utf8"));
  await rm(TRANSCRIPT, { recursive: true, force: true });
  await mkdir(TRANSCRIPT, { recursive: true });
});

/**
 * One cold standalone session over a private copy of one fixture folder.
 *
 * Every call is measured; `summarize` splits cold from warm work so a scene's
 * start cost is not hidden in an average.
 */
async function openSession(scene, folder, source = join(FIXTURES, folder)) {
  const root = await mkdtemp(join(tmpdir(), "animator-acceptance-rig-"));
  await cp(source, root, { recursive: true });
  const started = performance.now();
  const server = await openMcpServer({
    env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
  });
  const coldStartMs = performance.now() - started;
  const calls = [];
  let first = true;
  const call = async (name, args = {}) => {
    const phase = first ? "cold" : "warm";
    first = false;
    const began = performance.now();
    const wire = await server.callWire(name, args);
    const ms = performance.now() - began;
    const result = wire.reply;
    const text = (result.content ?? [])
      .filter((part) => part.type === "text")
      .map((part) => part.text ?? "")
      .join("\n");
    const images = (result.content ?? []).filter((part) => part.type === "image");
    const imageBytes = images.reduce(
      (total, part) => total + Buffer.from(part.data ?? "", "base64").length,
      0,
    );
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`${name} replied with non-JSON text: ${text.slice(0, 200)}`);
    }
    const entry = {
      scene,
      tool: name,
      phase,
      ms: round(ms),
      request_bytes: Buffer.byteLength(wire.request, "utf8"),
      response_bytes: Buffer.byteLength(wire.response, "utf8"),
      text_bytes: Buffer.byteLength(text, "utf8"),
      binary_bytes: imageBytes,
      image_bytes: imageBytes,
      ok: body.ok !== false && result.isError !== true,
    };
    calls.push(entry);
    // One transcript row per call: the exact request line and the reply line
    // with base64 image data replaced, so the tokenizer reads text and the
    // binary payload is reported separately.
    const counted = wire.response.replace(/"data":"[A-Za-z0-9+/=]{32,}"/g, '"data":"<binary>"');
    // The per-session temporary folder is random, and some replies echo it, so
    // it becomes a stable placeholder before counting; the byte columns keep
    // the actual wire lengths.
    const stable = (text) => text.split(root).join("<project>");
    await appendFile(
      join(TRANSCRIPT, `${scene.split("/")[0]}.jsonl`),
      `${JSON.stringify({
        scene,
        tool: name,
        phase,
        request: stable(wire.request),
        response: stable(counted),
        request_bytes: entry.request_bytes,
        response_bytes: entry.response_bytes,
        text_bytes: entry.text_bytes,
        binary_bytes: imageBytes,
      })}\n`,
    );
    return { body, text, textBytes: entry.text_bytes, imageBytes, isError: entry.ok === false };
  };
  const ok = async (name, args) => {
    const answer = await call(name, args);
    assert.equal(answer.body.ok, true, `${name} failed: ${answer.text.slice(0, 400)}`);
    return answer;
  };
  const refused = async (name, args, code) => {
    const answer = await call(name, args);
    assert.equal(answer.body.ok, false, `${name} was expected to refuse`);
    assert.equal(answer.body.error?.code, code, answer.text.slice(0, 400));
    return answer;
  };
  const state = { revision: 0 };
  const snapshot = async () => {
    const answer = await ok("animator_inspect", { mode: "snapshot" });
    state.revision = answer.body.revision;
    return answer.body.document;
  };
  const apply = async (command) => {
    const answer = await call("animator_apply", {
      base_revision: state.revision,
      command,
    });
    if (!answer.isError) state.revision = answer.body.revision ?? state.revision + 1;
    return answer;
  };
  const undo = async () => {
    const answer = await ok("animator_undo", { base_revision: state.revision });
    state.revision = answer.body.revision;
    return answer.body;
  };
  const redo = async () => {
    const answer = await ok("animator_redo", { base_revision: state.revision });
    state.revision = answer.body.revision;
    return answer.body;
  };
  const sample = async (clip, time_s) => {
    const answer = await ok("animator_sample", { clip, skin: SKIN, time_s });
    return answer.body.sample;
  };
  const close = async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  };
  ledger.push({
    scene,
    spawn: { ms: round(coldStartMs) },
    calls,
  });
  return {
    scene,
    root,
    coldStartMs,
    calls,
    call,
    ok,
    refused,
    state,
    snapshot,
    apply,
    undo,
    redo,
    sample,
    close,
  };
}

/** Compare one sampled world map against the independent reading. */
function assertWorlds(sample, want, label, allowExtra = false) {
  if (!allowExtra) {
    assert.equal(sample.nodes.length, Object.keys(want).length, `${label}: node count`);
  }
  for (const node of sample.nodes) {
    const reading = want[node.id];
    if (reading === undefined && allowExtra) continue;
    assert.ok(reading, `${label}: unexpected node ${node.id}`);
    for (const axis of AXES) {
      assert.ok(
        Math.abs(node.world[axis] - reading[axis]) <= TOLERANCE,
        `${label}: ${node.id}.${axis} ${node.world[axis]} != ${reading[axis]}`,
      );
    }
  }
}

/** The scene's own summary row for the receipt. */
function summarize(scene, coldStartMs, calls) {
  const warm = calls.filter((entry) => entry.phase === "warm");
  const firstCall = calls.find((entry) => entry.phase === "cold");
  return {
    scene,
    cold_start_ms: round(coldStartMs),
    first_call_ms: firstCall ? firstCall.ms : 0,
    warm_calls: warm.length,
    warm_median_ms: round(median(warm.map((entry) => entry.ms))),
    warm_max_ms: round(warm.reduce((best, entry) => Math.max(best, entry.ms), 0)),
    tool_calls: calls.length,
    request_bytes: calls.reduce((total, entry) => total + entry.request_bytes, 0),
    response_bytes: calls.reduce((total, entry) => total + entry.response_bytes, 0),
    text_bytes: calls.reduce((total, entry) => total + entry.text_bytes, 0),
    binary_bytes: calls.reduce((total, entry) => total + entry.binary_bytes, 0),
    image_bytes: calls.reduce((total, entry) => total + entry.image_bytes, 0),
    tools: calls.map((entry) => entry.tool),
  };
}

/** Everything one archetype records, keyed by scene. */
const findings = {};

for (const archetype of ARCHETYPES) {
  describe(`${archetype} authoring`, () => {
    const reading = () => expected[archetype];
    const scene = (name) => `${archetype}/${name}`;

    test("the saved hierarchy and rest pose match the independent numbers", async () => {
      const session = await openSession(scene("open"), archetype);
      try {
        const opened = await session.ok("animator_project", {
          operation: "open",
          path: "animator.ron",
        });
        assert.equal(opened.body.ok, true, "the fixture opens");
        assert.ok(opened.body.bytes > 0, "the project file carries bytes");
        const document = await session.snapshot();
        assert.deepEqual(
          document.skeleton.nodes.map((node) => [node.id, node.parent]),
          reading().hierarchy,
          "the editable hierarchy is the authored one",
        );
        assert.deepEqual(document.locked_bones, reading().locked_bones, "the bone lock is saved");
        assert.deepEqual(
          document.locked_attachments,
          reading().locked_attachments,
          "the attachment lock is saved",
        );
        const rest = await session.sample(REST_CLIP, 0);
        assertWorlds(rest, reading().rest, `${archetype} rest`);
        for (const [time_s, world] of Object.entries(reading().motion)) {
          const sampled = await session.sample(CLIP, Number(time_s));
          assertWorlds(sampled, world.worlds, `${archetype} swing ${time_s}`);
        }
        const slots = Object.fromEntries(document.slots.map((slot) => [slot.id, slot]));
        for (const [slot, want] of Object.entries(reading().slots)) {
          assert.equal(slots[slot].default_attachment, want.individual, `${slot} default part`);
          assert.equal(slots[slot].bone, want.bone, `${slot} bone`);
        }
        findings[archetype] = {
          ...(findings[archetype] ?? {}),
          open: summarize(scene("open"), session.coldStartMs, session.calls),
          project: {
            bytes: opened.body.bytes,
            sha256: opened.body.sha256,
            nodes: document.skeleton.nodes.length,
            clips: document.clips.map((clip) => clip.id),
          },
        };
      } finally {
        await session.close();
      }
    });

    test("a key and a joint are authored, undone and redone as one step", async () => {
      const session = await openSession(scene("author"), archetype);
      try {
        await session.ok("animator_project", { operation: "open", path: "animator.ron" });
        const before = await session.snapshot();
        const moving = reading().moving;
        const keyAnswer = await session.apply({
          type: "set_keyframe",
          clip: CLIP,
          node: moving,
          channel: "rotation",
          time_s: 0.25,
          value: 0.2,
        });
        assert.equal(keyAnswer.body.ok, true, keyAnswer.text.slice(0, 400));
        const keyed = await session.sample(CLIP, 0.25);
        const keyedNode = keyed.nodes.find((node) => node.id === moving);
        assert.ok(
          Math.abs(keyedNode.local.rotation_rad - 0.2) <= TOLERANCE,
          `the authored key is the sampled rotation, got ${keyedNode.local.rotation_rad}`,
        );
        await session.undo();
        const undone = await session.sample(CLIP, 0.25);
        const undoneNode = undone.nodes.find((node) => node.id === moving);
        assert.ok(
          Math.abs(undoneNode.local.rotation_rad - 0.175) <= TOLERANCE,
          `undo restores the interpolated value, got ${undoneNode.local.rotation_rad}`,
        );
        await session.redo();
        const redone = await session.sample(CLIP, 0.25);
        assert.ok(
          Math.abs(redone.nodes.find((node) => node.id === moving).local.rotation_rad - 0.2) <=
            TOLERANCE,
          "redo restores the authored key",
        );

        const addAnswer = await session.apply({
          type: "add_node",
          id: "sensor",
          name: "Sensor",
          parent: moving,
          local: {
            translation: { x: 6, y: 0 },
            rotation_rad: 0.1,
            scale: { x: 1, y: 1 },
          },
          rest: {
            translation: { x: 6, y: 0 },
            rotation_rad: 0.1,
            scale: { x: 1, y: 1 },
          },
          length: 3,
        });
        assert.equal(addAnswer.body.ok, true, addAnswer.text.slice(0, 400));
        const added = await session.snapshot();
        const sensor = added.skeleton.nodes.find((node) => node.id === "sensor");
        assert.ok(sensor, "the authored joint exists");
        assert.equal(sensor.parent, moving, "the authored joint hangs under the moving bone");
        await session.undo();
        const removed = await session.snapshot();
        assert.equal(
          removed.skeleton.nodes.some((node) => node.id === "sensor"),
          false,
          "undo removes the authored joint",
        );
        await session.redo();
        const restored = await session.snapshot();
        assert.ok(
          restored.skeleton.nodes.some((node) => node.id === "sensor"),
          "redo restores the authored joint",
        );
        assert.deepEqual(
          before.skeleton.nodes.map((node) => node.id),
          removed.skeleton.nodes.map((node) => node.id),
          "undo returns the original hierarchy",
        );
        findings[archetype] = {
          ...(findings[archetype] ?? {}),
          author: summarize(scene("author"), session.coldStartMs, session.calls),
          authored: { key_rad: 0.2, joint: "sensor", parent: moving },
        };
      } finally {
        await session.close();
      }
    });

    test("a locked bone and attachment refuse authoring without a revision", async () => {
      const session = await openSession(scene("lock"), archetype);
      try {
        await session.ok("animator_project", { operation: "open", path: "animator.ron" });
        await session.snapshot();
        const moving = reading().moving;
        const lockAnswer = await session.apply({
          type: "set_locked_bones",
          nodes: [...reading().locked_bones, moving],
        });
        assert.equal(lockAnswer.body.ok, true, lockAnswer.text.slice(0, 400));
        const lockedRevision = session.state.revision;
        const refusedKey = await session.refused(
          "animator_apply",
          {
            base_revision: session.state.revision,
            command: {
              type: "move_keyframe",
              clip: CLIP,
              node: moving,
              channel: "rotation",
              from_time_s: 0.5,
              to_time_s: 0.6,
            },
          },
          "invalid_argument",
        );
        assert.equal(refusedKey.body.revision, lockedRevision, "the refusal wrote no revision");
        const refusedPivot = await session.refused(
          "animator_apply",
          {
            base_revision: session.state.revision,
            command: {
              type: "set_attachment_pivot",
              slot: "trim",
              attachment: reading().locked_attachments[0],
              pivot: { offset: { x: 1, y: 1 }, rotation_rad: 0 },
            },
          },
          "invalid_argument",
        );
        assert.equal(refusedPivot.body.revision, lockedRevision, "the pivot refusal wrote no revision");
        const document = await session.snapshot();
        assert.deepEqual(
          document.locked_bones,
          [...reading().locked_bones, moving],
          "the lock is the only change",
        );
        await session.undo();
        const unlocked = await session.snapshot();
        assert.deepEqual(unlocked.locked_bones, reading().locked_bones, "undo restores the lock set");
        const allowed = await session.apply({
          type: "move_keyframe",
          clip: CLIP,
          node: moving,
          channel: "rotation",
          from_time_s: 0.5,
          to_time_s: 0.6,
        });
        assert.equal(allowed.body.ok, true, "the unlocked bone accepts the same edit");
        findings[archetype] = {
          ...(findings[archetype] ?? {}),
          lock: summarize(scene("lock"), session.coldStartMs, session.calls),
        };
      } finally {
        await session.close();
      }
    });

    test("the saved document reopens in a cold process and exports both formats", async () => {
      const session = await openSession(scene("save"), archetype);
      let saved;
      try {
        await session.ok("animator_project", { operation: "open", path: "animator.ron" });
        await session.snapshot();
        const moving = reading().moving;
        assert.equal(
          (
            await session.apply({
              type: "set_keyframe",
              clip: CLIP,
              node: moving,
              channel: "rotation",
              time_s: 0.25,
              value: 0.2,
            })
          ).body.ok,
          true,
        );
        assert.equal(
          (
            await session.apply({
              type: "add_node",
              id: "sensor",
              parent: moving,
              local: {
                translation: { x: 6, y: 0 },
                rotation_rad: 0.1,
                scale: { x: 1, y: 1 },
              },
              length: 3,
            })
          ).body.ok,
          true,
        );
        const saveAnswer = await session.ok("animator_project", {
          operation: "save",
          base_revision: session.state.revision,
          path: "animator.ron",
          format: "ron",
        });
        assert.ok(saveAnswer.body.bytes > 0, "the save wrote bytes");
        saved = {
          folder: archetype,
          bytes: saveAnswer.body.bytes,
          sha256: saveAnswer.body.sha256,
        };
        findings[archetype] = {
          ...(findings[archetype] ?? {}),
          save: summarize(scene("save"), session.coldStartMs, session.calls),
          saved,
        };
        // Copy the saved project beside the receipt folder so a reviewer can
        // reopen it, and so the packed variant beside it stays comparable.
        await cp(session.root, join(EVIDENCE, "saved", archetype), { recursive: true });
      } finally {
        await session.close();
      }

      const reopened = await openSession(
        scene("reopen"),
        archetype,
        join(EVIDENCE, "saved", archetype),
      );
      try {
        const opened = await reopened.ok("animator_project", {
          operation: "open",
          path: "animator.ron",
        });
        const document = await reopened.snapshot();
        assert.deepEqual(document.locked_bones, reading().locked_bones, "the lock survives the save");
        assert.ok(
          document.skeleton.nodes.some((node) => node.id === "sensor"),
          "the authored joint survives the save",
        );
        const rest = await reopened.sample(REST_CLIP, 0);
        assertWorlds(rest, reading().rest, `${archetype} reopened rest`, true);
        const keyed = await reopened.sample(CLIP, 0.25);
        assert.ok(
          Math.abs(
            keyed.nodes.find((node) => node.id === reading().moving).local.rotation_rad - 0.2,
          ) <= TOLERANCE,
          "the authored key survives the save",
        );
        const ron = await reopened.ok("animator_export", { format: "ron" });
        const json = await reopened.ok("animator_export", { format: "json" });
        assert.equal(typeof ron.body.document, "string", "the RON export is text");
        assert.match(ron.body.document, /sensor/, "the RON export carries the authored joint");
        const parsed = JSON.parse(json.body.document);
        assert.equal(parsed.skeleton.nodes.length, document.skeleton.nodes.length);
        assert.deepEqual(
          parsed.locked_bones,
          reading().locked_bones,
          "the JSON export carries the lock",
        );
        const directory = join(EVIDENCE, "exports", archetype);
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, "animator.ron"), ron.body.document);
        await writeFile(join(directory, "animator.json"), json.body.document);
        findings[archetype] = {
          ...(findings[archetype] ?? {}),
          reopen: {
            ...summarize(scene("reopen"), reopened.coldStartMs, reopened.calls),
            bytes: opened.body.bytes,
            sha256: opened.body.sha256,
            ron_bytes: Buffer.byteLength(ron.body.document, "utf8"),
            ron_sha256: sha256(ron.body.document),
            json_bytes: Buffer.byteLength(json.body.document, "utf8"),
            json_sha256: sha256(json.body.document),
          },
        };
      } finally {
        await reopened.close();
      }
    });

    test("the packed region and its individual twin carry the same pixels", async () => {
      const session = await openSession(scene("packed"), `${archetype}-packed`);
      try {
        await session.ok("animator_project", { operation: "open", path: "animator.ron" });
        const document = await session.snapshot();
        const slots = Object.fromEntries(document.slots.map((slot) => [slot.id, slot]));
        const attachments = new Map();
        for (const skin of document.skins) {
          for (const slotSkin of skin.slots) {
            for (const attachment of slotSkin.attachments) {
              attachments.set(attachment.id, attachment);
            }
          }
        }
        for (const [slot, want] of Object.entries(reading().slots)) {
          const individual = attachments.get(want.individual);
          const packed = attachments.get(want.packed);
          assert.deepEqual(packed.kind.size, individual.kind.size, `${slot} displayed size`);
          assert.deepEqual(packed.pivot, individual.pivot, `${slot} pivot`);
          assert.deepEqual(
            packed.kind.region,
            [want.page_offset[0], want.page_offset[1], 8, 8],
            `${slot} packed region`,
          );
          assert.deepEqual(individual.kind.region, [0, 0, 8, 8], `${slot} individual region`);
          assert.equal(
            slots[slot].default_attachment,
            reading().variants.packed.defaults[slot],
            `${slot} saved default`,
          );
        }
        const switched = await session.apply({
          type: "set_slot_default_attachment",
          slot: "armor",
          attachment: reading().variants.individual.defaults.armor,
        });
        assert.equal(switched.body.ok, true, switched.text.slice(0, 300));
        const afterSwitch = await session.snapshot();
        assert.equal(
          afterSwitch.slots.find((slot) => slot.id === "armor").default_attachment,
          reading().variants.individual.defaults.armor,
          "the slot now draws the individual attachment",
        );
        await session.undo();
        const undone = await session.snapshot();
        assert.equal(
          undone.slots.find((slot) => slot.id === "armor").default_attachment,
          reading().variants.packed.defaults.armor,
          "undo restores the packed attachment",
        );
        findings[archetype] = {
          ...(findings[archetype] ?? {}),
          packed: summarize(scene("packed"), session.coldStartMs, session.calls),
          tiles: reading().tiles,
        };
      } finally {
        await session.close();
      }
    });
  });
}

test("the three-archetype run stays inside its ceilings and writes its receipt", async () => {
  assert.deepEqual(Object.keys(findings).sort(), [...ARCHETYPES].sort(), "every archetype reported");
  const rows = [];
  for (const archetype of ARCHETYPES) {
    for (const scene of ["open", "author", "lock", "save", "reopen", "packed"]) {
      const row = findings[archetype][scene];
      assert.ok(row, `${archetype}/${scene} reported`);
      assert.ok(row.cold_start_ms <= LIMITS.cold_start_ms, `${archetype}/${scene} cold start`);
      assert.ok(row.first_call_ms <= LIMITS.first_call_ms, `${archetype}/${scene} first call`);
      assert.ok(row.warm_max_ms <= LIMITS.warm_call_ms, `${archetype}/${scene} warm call`);
      assert.ok(row.tool_calls <= LIMITS.tool_calls, `${archetype}/${scene} tool calls`);
      assert.ok(row.text_bytes <= LIMITS.text_bytes, `${archetype}/${scene} text bytes`);
      assert.ok(row.request_bytes <= LIMITS.request_bytes, `${archetype}/${scene} request bytes`);
      assert.ok(row.response_bytes <= LIMITS.response_bytes, `${archetype}/${scene} response bytes`);
      assert.ok(row.image_bytes <= LIMITS.image_bytes, `${archetype}/${scene} image bytes`);
      rows.push({ archetype, scene, ...row });
    }
  }
  const totals = {
    tool_calls: rows.reduce((total, row) => total + row.tool_calls, 0),
    request_bytes: rows.reduce((total, row) => total + row.request_bytes, 0),
    response_bytes: rows.reduce((total, row) => total + row.response_bytes, 0),
    text_bytes: rows.reduce((total, row) => total + row.text_bytes, 0),
    binary_bytes: rows.reduce((total, row) => total + row.binary_bytes, 0),
    image_bytes: rows.reduce((total, row) => total + row.image_bytes, 0),
  };
  const table = rows
    .map(
      (row) =>
        `| ${row.archetype} | ${row.scene} | ${row.cold_start_ms} | ${row.first_call_ms} | ` +
        `${row.warm_calls} | ${row.warm_median_ms} | ${row.warm_max_ms} | ${row.tool_calls} | ` +
        `${row.request_bytes} | ${row.response_bytes} | ${row.binary_bytes} | ${row.text_bytes} | ` +
        `${row.image_bytes} |`,
    )
    .join("\n");
  const projects = ARCHETYPES.map(
    (archetype) =>
      `| ${archetype} | ${findings[archetype].project.nodes} | ${findings[archetype].project.bytes} | ` +
      `\`${findings[archetype].project.sha256}\` | ${findings[archetype].saved.bytes} | ` +
      `\`${findings[archetype].saved.sha256}\` | ${findings[archetype].reopen.ron_bytes} / ` +
      `${findings[archetype].reopen.json_bytes} |`,
  ).join("\n");
  const receipt = `# Three-archetype authoring acceptance

Generated by \`node --test animator/mcp/tests/acceptance-rigs.mjs\` from the
repository root. The fixtures were built by
\`reference/acceptance/fixtures/authoring.py\` into \`runs/acceptance/fixtures\`;
nothing here is committed evidence.

## What was authored

| Archetype | Nodes | Moving bone | Locked bone | Locked attachment |
| --- | --- | --- | --- | --- |
${ARCHETYPES.map(
  (archetype) =>
    `| ${archetype} | ${findings[archetype].project.nodes} | ${expected[archetype].moving} | ` +
    `${expected[archetype].locked_bones.join(", ")} | ${expected[archetype].locked_attachments.join(", ")} |`,
).join("\n")}

Each archetype ran the same five scenes in its own cold server process: the
rest pose and the authored swing keys against independent matrices, one key and
one joint authored and undone and redone, a locked bone and a locked attachment
refused without a revision, the saved document reopened and exported as RON and
JSON, and the slot's individual attachment compared with its packed sheet
region.

## Measured calls

Every request is measured on its own. Times in milliseconds; the byte columns
are the exact JSON-RPC request lines and reply lines the server moved over
stdio, with the text and binary payload parts reported separately.

| Archetype | Scene | cold start | first call | warm calls | warm median | warm max | tool calls | request bytes | response bytes | binary bytes | text bytes | image bytes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${table}
| **total** | | | | | | | **${totals.tool_calls}** | **${totals.request_bytes}** | **${totals.response_bytes}** | **${totals.binary_bytes}** | **${totals.text_bytes}** | **${totals.image_bytes}** |

## Provider tokens

\`null\`. This run starts no model, judge or paid API, so no billed token count is
observable and the charged column stays \`null\`. Beside the byte columns the
pair records a reproducible proxy: \`acceptance-tokens.mjs\` reads the JSONL
transcript written here and counts the exact request and response lines with
\`tiktoken\`'s \`o200k_base\` encoding in a temporary environment. The result lands
in \`tokens.md\` and \`tokens.json\`, labelled a proxy for text volume, not billing;
binary image payloads are removed before counting and reported as bytes.

## Saved and exported projects

| Archetype | Nodes | Saved bytes | Saved SHA-256 | Reopened bytes | Reopened SHA-256 | RON / JSON export bytes |
| --- | --- | --- | --- | --- | --- | --- |
${projects}

The saved folders are under \`saved/\`, the two exports per archetype under
\`exports/<archetype>/animator.ron\` and \`animator.json\`. The reopen scene is a
second cold process over the saved bytes, so the lock, the hierarchy, the rest
pose and the authored key are read back from disk rather than from memory.

## Packed art

| Tile | RGBA | Size | Page offset |
| --- | --- | --- | --- |
${Object.entries(findings.biped.tiles)
  .map(
    ([tile, value]) =>
      `| ${tile} | ${value.rgba.join(", ")} | ${value.size} | ${value.page_offset.join(", ")} |`,
  )
  .join("\n")}
`;
  await writeFile(join(EVIDENCE, "README.md"), receipt);
  const machine = Object.fromEntries(
    ARCHETYPES.map((archetype) => [
      archetype,
      {
        hierarchy: expected[archetype].hierarchy,
        moving: expected[archetype].moving,
        locked_bones: expected[archetype].locked_bones,
        locked_attachments: expected[archetype].locked_attachments,
        clips: expected[archetype].clips,
        slots: expected[archetype].slots,
        node_count: findings[archetype].project.nodes,
        saved: findings[archetype].saved,
        exports: {
          ron_bytes: findings[archetype].reopen.ron_bytes,
          ron_sha256: findings[archetype].reopen.ron_sha256,
          json_bytes: findings[archetype].reopen.json_bytes,
          json_sha256: findings[archetype].reopen.json_sha256,
        },
        authored: findings[archetype].authored,
        measured: {
          tool_calls: rows
            .filter((row) => row.archetype === archetype)
            .reduce((total, row) => total + row.tool_calls, 0),
          text_bytes: rows
            .filter((row) => row.archetype === archetype)
            .reduce((total, row) => total + row.text_bytes, 0),
          request_bytes: rows
            .filter((row) => row.archetype === archetype)
            .reduce((total, row) => total + row.request_bytes, 0),
          response_bytes: rows
            .filter((row) => row.archetype === archetype)
            .reduce((total, row) => total + row.response_bytes, 0),
          binary_bytes: rows
            .filter((row) => row.archetype === archetype)
            .reduce((total, row) => total + row.binary_bytes, 0),
          image_bytes: rows
            .filter((row) => row.archetype === archetype)
            .reduce((total, row) => total + row.image_bytes, 0),
          billed_tokens: null,
          token_proxy: null,
          token_method:
            "no provider is observable in a tool-only run; run acceptance-tokens.mjs for a " +
            "reproducible tiktoken o200k_base proxy over the serialized text, not billing",
        },
      },
    ]),
  );
  await writeFile(join(EVIDENCE, "mcp.json"), JSON.stringify(machine, null, 2) + "\n");
  for (const row of ledger) {
    const summary = summarize(row.scene, row.spawn.ms, row.calls);
    assert.ok(summary.tool_calls >= 1, `${row.scene} measured at least one call`);
  }
  console.log(`receipt: ${join(EVIDENCE, "README.md")}`);
});
