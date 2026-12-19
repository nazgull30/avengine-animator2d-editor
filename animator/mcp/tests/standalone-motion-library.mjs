// Focused standalone MCP checks for the file-backed motion library.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store, sampler and retarget path an agent
// reaches over this surface through `animator_motion_library`.
//
// Coverage:
//
//   1. the store is off until a host names an allowed root, and a private
//      session advertises only the saved source;
//   2. `save` is revision-bound, keeps provenance and never stores a clip
//      without an open document; `list` pages metadata and never returns a
//      snapshot body; `read` returns the exact stored RON text when asked;
//   3. label, id and timestamp collisions are refused instead of resolved, and
//      `overwrite` replaces only the entry it names;
//   4. `apply` retargets an entry with the suggested role map, commits exactly
//      one undoable revision, and preserves the target's contact points;
//   5. explicit joint mappings win, and an unknown or doubly claimed target is
//      refused before anything is written;
//   6. an unsupported source or target constraint chain and an unmapped track
//      are reported as `retarget_error` without writing, and the documented
//      `bake_fps` and `target_stack` switches make them transferable;
//   7. two separate server processes share one root, so a save in the first is
//      visible to the second over plain stdio;
//   8. a deterministic fault in the index write restores the payload it replaced
//      or removes the one it added, so a retried save and a reopened store see
//      one state.
//
// Run with: node --test animator/mcp/tests/standalone-motion-library.mjs

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { composeMotionLibrary, suggestJointMap } from "../motion-library.mjs";
import { createSession } from "../protocol.mjs";
import { composeTargets, tools as advertised } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(here, "../server.mjs");
const orbitRon = await readFile(resolve(here, "../../../examples/orbit/animator.ron"), "utf8");

const bodyOf = (result) => JSON.parse(result.content[0].text);

const transform = () => ({
  translation: { x: 0, y: 0 },
  rotation_rad: 0,
  scale: { x: 1, y: 1 },
});

const node = (id, name, parent, length = 4) => ({
  id,
  name,
  parent,
  rest: transform(),
  local: transform(),
  length,
});

const rotationKeys = (values) =>
  values.map((value, index) => ({
    time_s: index / 10,
    value,
    interpolation: { mode: "linear" },
  }));

const translationKeys = (values) =>
  values.map((value, index) => ({
    time_s: index / 10,
    value: { x: value, y: 0 },
    interpolation: { mode: "linear" },
  }));

/// A seven-joint rig whose joint ids follow one studio convention.
const SOURCE_NODES = [
  ["root", "Root", null],
  ["upper_arm.L", "Upper Arm L", "root"],
  ["forearm.L", "Forearm L", "upper_arm.L"],
  ["upper_arm.R", "Upper Arm R", "root"],
  ["forearm.R", "Forearm R", "upper_arm.R"],
  ["thigh.L", "Thigh L", "root"],
  ["shin.L", "Shin L", "thigh.L"],
];

/// The same body with readable joint names and a different id convention.
const TARGET_NODES = [
  ["root", "Root", null],
  ["left_arm", "Left Arm", "root"],
  ["left_forearm", "Left Forearm", "left_arm"],
  ["right_arm", "Right Arm", "root"],
  ["right_forearm", "Right Forearm", "right_arm"],
  ["left_leg", "Left Leg", "root"],
  ["left_shin", "Left Shin", "left_leg"],
];

const skinOf = (slotId, attachmentId) => ({
  id: "default",
  name: "Default",
  slots: [
    {
      slot: slotId,
      attachments: [
        {
          id: attachmentId,
          name: "Art",
          kind: { kind: "rect", size: { x: 4, y: 8 } },
          pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
        },
      ],
    },
  ],
});

/**
 * Build one test document.
 *
 * @param {object} options Document shape.
 * @param {string} options.name Document name.
 * @param {Array<[string, string, string|null]>} options.nodes Joint rows.
 * @param {Record<string, object>} options.tracks Clip transform tracks by node id.
 * @param {string} options.clip Clip id.
 * @param {object[]} [options.constraints] Constraint list.
 * @param {object[]} [options.influence_tracks] Per-clip influence tracks.
 * @param {object[]} [options.contact_points] Contact points.
 * @returns {string} JSON document text.
 */
function document({
  name,
  nodes,
  tracks,
  clip,
  constraints = [],
  influence_tracks = undefined,
  contact_points = undefined,
}) {
  const body = {
    schema_version: 2,
    name,
    units: { pixels_per_unit: 1 },
    skeleton: { nodes: nodes.map(([id, label, parent]) => node(id, label, parent)) },
    slots: [
      {
        id: "body",
        name: "Body",
        bone: "root",
        layer: "body",
        default_attachment: "body.art",
        draw_order: 0,
      },
    ],
    skins: [skinOf("body", "body.art")],
    default_skin: "default",
    layers: [{ id: "body", name: "Body", visible: true, locked: false, mask: null }],
    masks: [],
    constraints,
    poses: [],
    clips: [
      {
        id: clip,
        name: "Walk",
        duration_s: 1,
        looping: true,
        mask: null,
        transform_tracks: Object.entries(tracks).map(([nodeId, channels]) => ({
          node: nodeId,
          translation: channels.translation ?? [],
          rotation: channels.rotation ?? [],
          scale: [],
        })),
        attachment_tracks: [],
        draw_order_tracks: [],
        events: [],
        ...(influence_tracks === undefined ? {} : { influence_tracks }),
      },
    ],
  };
  if (contact_points !== undefined) body.contact_points = contact_points;
  return JSON.stringify(body);
}

/// The transferable source: a rotation and a translation key on every joint.
/// Every source joint carries its own motion, so a swapped mapping is visible.
const sourceRotation = (index) => rotationKeys([0, 0.2 * (index + 1), 0.4 * (index + 1)]);

const SOURCE = document({
  name: "source_rig",
  nodes: SOURCE_NODES,
  clip: "walk",
  tracks: Object.fromEntries(
    SOURCE_NODES.map(([id], index) => [
      id,
      { rotation: sourceRotation(index), translation: translationKeys([0, 1]) },
    ]),
  ),
});

/// The open target: readable ids, an idle clip and two authored contact points.
const TARGET = document({
  name: "target_rig",
  nodes: TARGET_NODES,
  clip: "idle",
  tracks: { left_arm: { rotation: rotationKeys([0]) } },
  contact_points: [
    { id: "heel.L", name: "Heel", node: "left_leg", local: { x: 0, y: -1 }, kind: "contact" },
    { id: "toe.L", name: "Toe", node: "left_leg", local: { x: 1, y: -1 }, kind: "contact" },
  ],
});

/// One enabled two-bone IK modifier over the arm of either rig.
const pin = (mid, tip, target) => ({
  id: "pin",
  name: "Pin",
  enabled: true,
  blend: 1,
  kind: { kind: "two_bone_ik", root: "root", mid, tip, target },
});

/** One isolated surface over a temp root. */
async function open(options = {}) {
  const root = options.root ?? (await mkdtemp(join(tmpdir(), "animator-motion-library-")));
  const owner = await createStandalone();
  const tools = composeMotionLibrary(owner, {
    mode: "standalone",
    env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
    ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
  });
  return {
    root,
    tools,
    call: (name, args) => tools.call(name, args),
    library: (args) => tools.call("animator_motion_library", args),
    close: () => owner.close(),
  };
}

/** Open one document and return its revision. */
async function load(surface, content) {
  const opened = bodyOf(await surface.call("animator_open", { content }));
  assert.equal(opened.ok, true, JSON.stringify(opened));
  return opened.revision;
}

/** Save the open clip and return the stored entry. */
async function save(surface, args) {
  const body = bodyOf(await surface.library({ action: "save", ...args }));
  assert.equal(body.ok, true, JSON.stringify(body));
  return body.entry;
}

const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
const call = (id, name, args) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

/** One stdio server run, as a promise so two of them can overlap. */
function runServer(root, lines) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [serverPath], {
      env: {
        ...process.env,
        AVENGINE_ANIMATOR_MCP_BRIDGE: "",
        AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", rejectRun);
    child.on("close", (status) => resolveRun({ status, stdout, stderr }));
    child.stdin.end(`${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
  });
}

/** Assert one run succeeded and decode its JSON-RPC replies in order. */
function repliesOf(run) {
  assert.equal(run.status, 0, run.stderr);
  return run.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/** Tool result bodies of one run, in request order, skipping initialize. */
function bodiesOf(run) {
  return repliesOf(run)
    .slice(1)
    .map((reply) => JSON.parse(reply.result.content[0].text));
}

/** Payload file names currently stored below one root. */
function payloadsOf(root) {
  return readdir(join(root, ".animator", "motion-library", "payloads"));
}

describe("standalone motion library", () => {
  test("stays off until a host names an allowed root", async () => {
    const owner = await createStandalone();
    try {
      const tools = composeMotionLibrary(owner, { mode: "standalone", env: {} });
      const body = bodyOf(await tools.call("animator_motion_library", { action: "context" }));
      assert.equal(body.ok, false);
      assert.equal(body.error.code, "library_unavailable");
      const list = bodyOf(await tools.call("animator_motion_library", { action: "list" }));
      assert.equal(list.error.code, "library_unavailable");
      const relative = composeMotionLibrary(owner, {
        mode: "standalone",
        env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: "relative/root" },
      });
      const refused = bodyOf(await relative.call("animator_motion_library", { action: "context" }));
      assert.equal(refused.error.code, "library_unavailable");
    } finally {
      await owner.close();
    }
  });

  test("advertises one standalone-only tool and keeps the bridge surface apart", async () => {
    const names = advertised.map((tool) => tool.name);
    assert.ok(names.includes("animator_motion_library"));
    const standalone = createSession({ tools: advertised, call: async () => ({ content: [] }), bridge: false });
    const bridge = createSession({ tools: advertised, call: async () => ({ content: [] }), bridge: true });
    assert.ok(standalone.toolNames().includes("animator_motion_library"));
    assert.equal(bridge.toolNames().includes("animator_motion_library"), false);
    assert.ok(bridge.toolNames().includes("animator_library"));
    assert.equal(standalone.toolNames().includes("animator_library"), false);
  });

  test("saves only an open clip at the caller's revision", async () => {
    const surface = await open();
    try {
      const empty = bodyOf(await surface.library({ action: "save", base_revision: 0, label: "Walk", clip: "walk" }));
      assert.equal(empty.error.code, "not_loaded");
      await load(surface, TARGET);
      const stale = bodyOf(
        await surface.library({ action: "save", base_revision: 7, label: "Walk", clip: "idle" }),
      );
      assert.equal(stale.error.code, "stale_revision");
      const unknown = bodyOf(
        await surface.library({ action: "save", base_revision: 0, label: "Walk", clip: "run" }),
      );
      assert.equal(unknown.error.code, "invalid_argument");
      const listed = bodyOf(await surface.library({ action: "list" }));
      assert.deepEqual(listed.entries, []);
    } finally {
      await surface.close();
    }
  });

  test("keeps the exact source text and its provenance across save, list and read", async () => {
    const surface = await open();
    try {
      await load(surface, SOURCE);
      const exported = bodyOf(await surface.call("animator_export", { format: "ron" }));
      const entry = await save(surface, {
        base_revision: 0,
        label: "  Studio Walk  ",
        clip: "walk",
        category: "walk",
        file_name: "studio.ron",
      });
      assert.equal(entry.label, "Studio Walk");
      assert.equal(entry.category, "walk");
      assert.equal(entry.clip_id, "walk");
      assert.equal(entry.source_file_name, "studio.ron");
      assert.equal(entry.source_bytes, Buffer.byteLength(exported.document, "utf8"));
      assert.equal(entry.record_version, 1);
      assert.deepEqual(entry.summary, {
        clip_name: "Walk",
        clip_duration_s: 1,
        node_count: SOURCE_NODES.length,
        clip_count: 1,
      });

      const context = bodyOf(await surface.library({ action: "context" }));
      assert.equal(context.ok, true);
      assert.equal(context.entries, 1);
      assert.equal(context.root.directory, ".animator/motion-library");
      assert.ok(context.bytes > 0);
      assert.deepEqual(context.actions, ["context", "list", "read", "save", "apply", "remove"]);

      const listed = bodyOf(await surface.library({ action: "list" }));
      assert.equal(listed.total, 1);
      assert.equal(Object.hasOwn(listed.entries[0], "document"), false);
      assert.equal(JSON.stringify(listed).includes("rnode"), false);

      const meta = bodyOf(await surface.library({ action: "read", id: entry.id }));
      assert.equal(meta.ok, true);
      assert.deepEqual(Object.keys(meta.document).sort(), ["bytes", "file_name", "format"]);
      assert.equal(meta.document.bytes, entry.source_bytes);

      const full = bodyOf(
        await surface.library({ action: "read", id: entry.id, include_document: true }),
      );
      assert.equal(full.document.ron, exported.document, "the snapshot must round-trip byte for byte");
      assert.equal(full.document.format, "ron");
      assert.equal(full.document.file_name, "studio.ron");
    } finally {
      await surface.close();
    }
  });

  test("refuses label, id and timestamp collisions instead of resolving them", async () => {
    const surface = await open();
    try {
      await load(surface, TARGET);
      const first = await save(surface, { base_revision: 0, label: "Idle", clip: "idle" });

      const duplicateLabel = bodyOf(
        await surface.library({ action: "save", base_revision: 0, label: " idle ", clip: "idle" }),
      );
      assert.equal(duplicateLabel.error.code, "duplicate_label");
      assert.equal(duplicateLabel.error.existing_id, first.id);

      const duplicateId = bodyOf(
        await surface.library({ action: "save", base_revision: 0, label: "Other", clip: "idle", id: first.id }),
      );
      assert.equal(duplicateId.error.code, "duplicate_id");
      assert.equal(duplicateId.error.existing_id, first.id);

      const staleRewrite = bodyOf(
        await surface.library({
          action: "save",
          base_revision: 0,
          label: "Idle",
          clip: "idle",
          overwrite: true,
          expected_updated_at: first.updated_at - 1,
        }),
      );
      assert.equal(staleRewrite.error.code, "conflict");
      assert.equal(staleRewrite.error.actual, first.updated_at);

      const replaced = bodyOf(
        await surface.library({
          action: "save",
          base_revision: 0,
          label: "Idle",
          clip: "idle",
          overwrite: true,
          expected_updated_at: first.updated_at,
        }),
      );
      assert.equal(replaced.ok, true);
      assert.equal(replaced.created, false);
      assert.equal(replaced.replaced_id, first.id);
      assert.ok(replaced.entry.updated_at > first.updated_at);
      assert.equal((bodyOf(await surface.library({ action: "list" }))).total, 1);

      const staleRemove = bodyOf(
        await surface.library({ action: "remove", id: first.id, expected_updated_at: first.updated_at }),
      );
      assert.equal(staleRemove.error.code, "conflict");
      const removed = bodyOf(await surface.library({ action: "remove", id: first.id }));
      assert.equal(removed.ok, true);
      assert.equal(removed.removed, first.id);
      assert.equal((bodyOf(await surface.library({ action: "read", id: first.id }))).error.code, "not_found");
      assert.equal((bodyOf(await surface.library({ action: "list" }))).total, 0);
    } finally {
      await surface.close();
    }
  });

  test("retargets an entry into exactly one undoable revision", async () => {
    const surface = await open();
    try {
      await load(surface, SOURCE);
      const entry = await save(surface, { base_revision: 0, label: "Studio Walk", clip: "walk" });
      await load(surface, TARGET);

      const before = bodyOf(await surface.call("animator_inspect", { mode: "contact_points", clip: "idle", time_s: 0.5 }));
      assert.equal(before.ok, true, JSON.stringify(before));

      const applied = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 0,
          id: entry.id,
          updated_at: entry.updated_at,
          target_clip: "studio_walk",
        }),
      );
      assert.equal(applied.ok, true, JSON.stringify(applied));
      assert.equal(applied.revision, 1);
      assert.equal(applied.clip_id, "studio_walk");
      assert.equal(applied.duration_s, 1);
      assert.equal(applied.mapped, SOURCE_NODES.length);
      assert.deepEqual(applied.unmatched, []);

      const document = bodyOf(await surface.call("animator_inspect", { mode: "snapshot" })).document;
      assert.deepEqual(document.clips.map((clip) => clip.id), ["idle", "studio_walk"]);
      const transferred = document.clips[1];
      assert.equal(transferred.transform_tracks.length, SOURCE_NODES.length);
      assert.deepEqual(
        transferred.transform_tracks.map((track) => track.node).sort(),
        TARGET_NODES.map(([id]) => id).sort(),
      );
      // Every transferred channel keeps one editable key per source key.
      for (const track of transferred.transform_tracks) {
        assert.equal(track.rotation.length, 3, track.node);
        assert.equal(track.translation.length, 2, track.node);
        assert.deepEqual(Object.keys(track.rotation[0]).sort(), [
          "interpolation",
          "time_s",
          "value",
        ]);
      }

      const after = bodyOf(await surface.call("animator_inspect", { mode: "contact_points", clip: "studio_walk", time_s: 0.5 }));
      assert.equal(after.ok, true, JSON.stringify(after));
      assert.deepEqual(after.contact_points, before.contact_points);

      const duplicate = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 1,
          id: entry.id,
          target_clip: "studio_walk",
        }),
      );
      assert.equal(duplicate.error.code, "duplicate_clip");
      assert.equal(duplicate.revision, 1);

      const reverts = bodyOf(await surface.call("animator_undo", { base_revision: 1 }));
      assert.deepEqual(reverts, { ok: true, revision: 2 });
      const reverted = bodyOf(await surface.call("animator_inspect", { mode: "snapshot" })).document;
      assert.deepEqual(reverted.clips.map((clip) => clip.id), ["idle"]);
    } finally {
      await surface.close();
    }
  });

  test("honours explicit joint mappings and refuses unusable ones", async () => {
    const surface = await open();
    try {
      await load(surface, SOURCE);
      const entry = await save(surface, { base_revision: 0, label: "Studio Walk", clip: "walk" });
      await load(surface, TARGET);

      const swapped = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 0,
          id: entry.id,
          target_clip: "mirrored",
          node_map: { "upper_arm.L": "right_arm", "upper_arm.R": "right_arm" },
        }),
      );
      assert.equal(swapped.error.code, "invalid_argument");
      assert.equal(swapped.revision, 0, "a refused mapping writes nothing");

      const unknown = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 0,
          id: entry.id,
          target_clip: "unknown_target",
          node_map: { "upper_arm.L": "missing_bone" },
        }),
      );
      assert.equal(unknown.error.code, "unknown_id");

      const overridden = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 0,
          id: entry.id,
          target_clip: "swapped",
          node_map: {
            "upper_arm.L": "right_arm",
            "forearm.L": "right_forearm",
            "upper_arm.R": "left_arm",
            "forearm.R": "left_forearm",
          },
        }),
      );
      assert.equal(overridden.ok, true, JSON.stringify(overridden));
      assert.equal(overridden.revision, 1);
      const document = bodyOf(await surface.call("animator_inspect", { mode: "snapshot" })).document;
      const values = Object.fromEntries(
        document.clips[1].transform_tracks.map((track) => [
          track.node,
          track.rotation.map((key) => key.value),
        ]),
      );
      // The left arm's own keys land on `right_arm`, and the right arm's on
      // `left_arm`, so the explicit swap decided the destination.
      const sourceLeft = sourceRotation(SOURCE_NODES.findIndex(([id]) => id === "upper_arm.L"));
      const sourceRight = sourceRotation(SOURCE_NODES.findIndex(([id]) => id === "upper_arm.R"));
      values.right_arm.forEach((value, index) => {
        assert.ok(Math.abs(value - sourceLeft[index].value) < 1e-6, `right_arm key ${index}`);
      });
      values.left_arm.forEach((value, index) => {
        assert.ok(Math.abs(value - sourceRight[index].value) < 1e-6, `left_arm key ${index}`);
      });
    } finally {
      await surface.close();
    }
  });

  test("reports unsupported constraint chains and unmapped tracks without writing", async () => {
    const surface = await open();
    try {
      // A target with an enabled constraint stack is refused until the caller
      // says how the new clip stays coherent with it.
      await load(surface, SOURCE);
      const entry = await save(surface, { base_revision: 0, label: "Studio Walk", clip: "walk" });
      const constrainedTarget = document({
        name: "constrained_target",
        nodes: TARGET_NODES,
        clip: "idle",
        tracks: { left_arm: { rotation: rotationKeys([0]) } },
        constraints: [pin("left_arm", "left_forearm", "left_shin")],
      });
      await load(surface, constrainedTarget);
      const strict = bodyOf(
        await surface.library({ action: "apply", base_revision: 0, id: entry.id, target_clip: "strict" }),
      );
      assert.equal(strict.ok, false);
      assert.equal(strict.error.code, "retarget_error");
      assert.equal(strict.revision, 0);
      const suppressed = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 0,
          id: entry.id,
          target_clip: "suppressed",
          target_stack: "suppress",
        }),
      );
      assert.equal(suppressed.ok, true, JSON.stringify(suppressed));
      const suppressedClip = bodyOf(await surface.call("animator_inspect", { mode: "snapshot" })).document.clips[1];
      assert.equal(suppressedClip.influence_tracks.length, 1);
      assert.equal(suppressedClip.influence_tracks[0].constraint, "pin");

      // A source clip whose influence is still active is refused until it is
      // baked at an explicit rate.
      const influencedSource = document({
        name: "influenced_source",
        nodes: SOURCE_NODES,
        clip: "walk",
        tracks: Object.fromEntries(
          SOURCE_NODES.map(([id]) => [id, { rotation: rotationKeys([0, 0.3]) }]),
        ),
        constraints: [{ ...pin("upper_arm.L", "forearm.L", "shin.L"), id: "tilt" }],
        influence_tracks: [
          {
            constraint: "tilt",
            keys: [{ time_s: 0, value: 0.5, interpolation: { mode: "linear" } }],
          },
        ],
      });
      await load(surface, influencedSource);
      const influencedEntry = await save(surface, { base_revision: 0, label: "Influenced", clip: "walk" });
      await load(surface, TARGET);
      const unbaked = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 0,
          id: influencedEntry.id,
          target_clip: "unbaked",
        }),
      );
      assert.equal(unbaked.error.code, "retarget_error");
      assert.equal(unbaked.revision, 0);
      const baked = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 0,
          id: influencedEntry.id,
          target_clip: "baked",
          bake_fps: 24,
        }),
      );
      assert.equal(baked.ok, true, JSON.stringify(baked));
      assert.equal(baked.revision, 1);

      // A source joint with no counterpart is rejected rather than dropped.
      const extraSource = document({
        name: "extra_source",
        nodes: [...SOURCE_NODES, ["antenna", "Antenna", "root"]],
        clip: "walk",
        tracks: Object.fromEntries(
          [...SOURCE_NODES, ["antenna", "Antenna", "root"]].map(([id]) => [
            id,
            { rotation: rotationKeys([0, 0.3]) },
          ]),
        ),
      });
      await load(surface, extraSource);
      const extraEntry = await save(surface, { base_revision: 0, label: "Extra", clip: "walk" });
      await load(surface, TARGET);
      const unmapped = bodyOf(
        await surface.library({ action: "apply", base_revision: 0, id: extraEntry.id, target_clip: "partial" }),
      );
      assert.equal(unmapped.ok, false);
      assert.equal(unmapped.error.code, "retarget_error");
      assert.equal(unmapped.revision, 0);
      const stillTarget = bodyOf(await surface.call("animator_inspect", { mode: "snapshot" })).document;
      assert.deepEqual(stillTarget.clips.map((clip) => clip.id), ["idle"]);
    } finally {
      await surface.close();
    }
  });

  test("keeps one store for two processes over stdio", async () => {
    const root = await mkdtemp(join(tmpdir(), "animator-motion-library-"));
    const script = (lines) =>
      spawnSync(process.execPath, [serverPath], {
        input: `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
        encoding: "utf8",
        timeout: 120_000,
        env: {
          ...process.env,
          AVENGINE_ANIMATOR_MCP_BRIDGE: "",
          AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root,
        },
      });
    const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
    const call = (id, name, args) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const first = script([
      initialize,
      call(2, "animator_open", { content: SOURCE }),
      call(3, "animator_motion_library", {
        action: "save",
        base_revision: 0,
        label: "Studio Walk",
        clip: "walk",
        file_name: "studio.ron",
      }),
    ]);
    assert.equal(first.status, 0, first.stderr);
    const saved = JSON.parse(first.stdout.split("\n").filter(Boolean)[2]).result;
    const entry = JSON.parse(saved.content[0].text).entry;

    const second = script([
      initialize,
      call(2, "animator_motion_library", { action: "list" }),
      call(3, "animator_motion_library", { action: "read", id: entry.id, include_document: true }),
      call(4, "animator_open", { content: TARGET }),
      call(5, "animator_motion_library", {
        action: "apply",
        base_revision: 0,
        id: entry.id,
        updated_at: entry.updated_at,
        target_clip: "from_disk",
      }),
    ]);
    assert.equal(second.status, 0, second.stderr);
    const replies = second.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const listed = JSON.parse(replies[1].result.content[0].text);
    assert.equal(listed.total, 1);
    assert.deepEqual(listed.entries[0], entry);
    const read = JSON.parse(replies[2].result.content[0].text);
    assert.ok(read.document.ron.includes("Studio Walk") === false, "the RON text is the document, not labels");
    assert.equal(read.document.file_name, "studio.ron");
    const applied = JSON.parse(replies[4].result.content[0].text);
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.clip_id, "from_disk");
  });

  test("serialises saves from two stdio processes without losing an entry", async () => {
    const root = await mkdtemp(join(tmpdir(), "animator-motion-library-"));
    const saveRun = (label) => [
      initialize,
      call(2, "animator_open", { content: SOURCE }),
      call(3, "animator_motion_library", { action: "save", base_revision: 0, label, clip: "walk" }),
    ];
    const [left, right] = await Promise.all([
      runServer(root, saveRun("Left Walk")),
      runServer(root, saveRun("Right Walk")),
    ]);
    const saved = [left, right].map((run, index) => {
      const body = bodiesOf(run)[1];
      assert.equal(body.ok, true, `save ${index}: ${JSON.stringify(body)}`);
      return body;
    });
    assert.deepEqual(
      saved.map((body) => body.library_revision).sort(),
      [1, 2],
      "both writes bumped one shared index revision",
    );
    const listed = bodiesOf(
      await runServer(root, [initialize, call(2, "animator_motion_library", { action: "list" })]),
    )[0];
    assert.equal(listed.total, 2);
    assert.deepEqual(listed.entries.map((entry) => entry.label).sort(), ["Left Walk", "Right Walk"]);
    const files = await payloadsOf(root);
    assert.equal(files.filter((name) => name.endsWith(".json")).length, 2);
    assert.deepEqual(files.filter((name) => !name.endsWith(".json")), [], "no temporary or lock file is left");
  });

  test("refuses the second of two concurrent saves for one label", async () => {
    const root = await mkdtemp(join(tmpdir(), "animator-motion-library-"));
    const saveRun = [
      initialize,
      call(2, "animator_open", { content: SOURCE }),
      call(3, "animator_motion_library", { action: "save", base_revision: 0, label: "Twin Walk", clip: "walk" }),
    ];
    const bodies = (await Promise.all([runServer(root, saveRun), runServer(root, saveRun)])).map(
      (run) => bodiesOf(run)[1],
    );
    assert.equal(bodies.filter((body) => body.ok === true).length, 1, JSON.stringify(bodies));
    assert.deepEqual(
      bodies.filter((body) => body.ok !== true).map((body) => body.error.code),
      ["duplicate_label"],
    );
    const listed = bodiesOf(
      await runServer(root, [initialize, call(2, "animator_motion_library", { action: "list" })]),
    )[0];
    assert.equal(listed.total, 1);
    assert.equal(listed.entries[0].label, "Twin Walk");
  });

  test("serialises a concurrent overwrite and remove into one coherent store", async () => {
    const root = await mkdtemp(join(tmpdir(), "animator-motion-library-"));
    const entry = bodiesOf(
      await runServer(root, [
        initialize,
        call(2, "animator_open", { content: SOURCE }),
        call(3, "animator_motion_library", { action: "save", base_revision: 0, label: "Shared Walk", clip: "walk" }),
      ]),
    )[1].entry;
    const [wrote, erased] = await Promise.all([
      runServer(root, [
        initialize,
        call(2, "animator_open", { content: SOURCE }),
        call(3, "animator_motion_library", {
          action: "save",
          base_revision: 0,
          label: "Shared Walk",
          clip: "walk",
          overwrite: true,
          expected_updated_at: entry.updated_at,
        }),
      ]),
      runServer(root, [
        initialize,
        call(2, "animator_motion_library", {
          action: "remove",
          id: entry.id,
          expected_updated_at: entry.updated_at,
        }),
      ]),
    ]);
    const results = [bodiesOf(wrote)[1], bodiesOf(erased)[0]];
    assert.equal(results.filter((body) => body.ok === true).length, 1, JSON.stringify(results));
    assert.deepEqual(
      results.filter((body) => body.ok !== true).map((body) => body.error.code),
      ["conflict"],
    );
    const winnerSaved = results[0].ok === true;
    const listed = bodiesOf(
      await runServer(root, [initialize, call(2, "animator_motion_library", { action: "list" })]),
    )[0];
    assert.equal(listed.total, winnerSaved ? 1 : 0);
    const files = await payloadsOf(root);
    assert.equal(files.filter((name) => name.endsWith(".json")).length, listed.total);
  });

  test("refuses a stale overwrite from another process and keeps the newer entry", async () => {
    const root = await mkdtemp(join(tmpdir(), "animator-motion-library-"));
    const saved = bodiesOf(
      await runServer(root, [
        initialize,
        call(2, "animator_open", { content: SOURCE }),
        call(3, "animator_motion_library", { action: "save", base_revision: 0, label: "Studio Walk", clip: "walk" }),
      ]),
    )[1];
    const newer = bodiesOf(
      await runServer(root, [
        initialize,
        call(2, "animator_open", { content: SOURCE }),
        call(3, "animator_motion_library", {
          action: "save",
          base_revision: 0,
          label: "Studio Walk",
          clip: "walk",
          overwrite: true,
          expected_updated_at: saved.entry.updated_at,
        }),
      ]),
    )[1];
    assert.equal(newer.ok, true, JSON.stringify(newer));
    assert.ok(newer.entry.updated_at > saved.entry.updated_at);
    const refused = bodiesOf(
      await runServer(root, [
        initialize,
        call(2, "animator_open", { content: SOURCE }),
        call(3, "animator_motion_library", {
          action: "save",
          base_revision: 0,
          label: "Studio Walk",
          clip: "walk",
          overwrite: true,
          expected_updated_at: saved.entry.updated_at,
        }),
      ]),
    )[1];
    assert.equal(refused.error.code, "conflict");
    assert.equal(refused.error.expected, saved.entry.updated_at);
    assert.equal(refused.error.actual, newer.entry.updated_at);
    const listed = bodiesOf(
      await runServer(root, [initialize, call(2, "animator_motion_library", { action: "list" })]),
    )[0];
    assert.equal(listed.total, 1);
    assert.equal(listed.entries[0].updated_at, newer.entry.updated_at);
  });

  test("reopens the store with the same pins and index revision", async () => {
    const root = await mkdtemp(join(tmpdir(), "animator-motion-library-"));
    const first = bodiesOf(
      await runServer(root, [
        initialize,
        call(2, "animator_open", { content: SOURCE }),
        call(3, "animator_motion_library", { action: "save", base_revision: 0, label: "Studio Walk", clip: "walk" }),
      ]),
    )[1];
    assert.equal(first.library_revision, 1);
    const reopened = bodiesOf(
      await runServer(root, [initialize, call(2, "animator_motion_library", { action: "list" })]),
    )[0];
    assert.equal(reopened.total, 1);
    const pin = reopened.entries[0].updated_at;
    const second = bodiesOf(
      await runServer(root, [
        initialize,
        call(2, "animator_open", { content: SOURCE }),
        call(3, "animator_motion_library", {
          action: "save",
          base_revision: 0,
          label: "Studio Walk",
          clip: "walk",
          overwrite: true,
          expected_updated_at: pin,
        }),
      ]),
    )[1];
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.created, false);
    assert.equal(second.replaced_id, reopened.entries[0].id);
    assert.equal(second.library_revision, 2);
    assert.ok(second.entry.updated_at > pin);
    const read = bodiesOf(
      await runServer(root, [
        initialize,
        call(2, "animator_motion_library", {
          action: "read",
          id: reopened.entries[0].id,
          include_document: true,
        }),
      ]),
    )[0];
    assert.equal(read.ok, true, JSON.stringify(read));
    assert.ok(read.document.ron.includes("skeleton"));
  });

  test("keeps the store intact when a write fails", async () => {
    const surface = await open();
    try {
      await load(surface, SOURCE);
      const first = await save(surface, { base_revision: 0, label: "Studio Walk", clip: "walk" });
      const payloads = join(surface.root, ".animator", "motion-library", "payloads");
      // A directory at the payload path makes the atomic rename fail, which is
      // the same failure an unwritable disk would raise.
      await mkdir(join(payloads, "blocked.json"));
      const failed = bodyOf(
        await surface.library({
          action: "save",
          base_revision: 0,
          label: "Blocked",
          clip: "walk",
          id: "blocked",
        }),
      );
      assert.equal(failed.ok, false);
      assert.equal(failed.error.code, "library_unavailable");
      assert.deepEqual(
        (await payloadsOf(surface.root)).sort(),
        [`${first.id}.json`, "blocked.json"].sort(),
        "a failed write leaves no temporary or orphan payload",
      );
      const listed = bodyOf(await surface.library({ action: "list" }));
      assert.equal(listed.total, 1);
      const read = bodyOf(
        await surface.library({ action: "read", id: first.id, include_document: true }),
      );
      assert.equal(read.ok, true);
      assert.equal(read.entry.updated_at, first.updated_at);
    } finally {
      await surface.close();
    }
  });

  test("restores the replaced payload when the index write fails", async () => {
    let fault = null;
    const surface = await open({
      hooks: {
        beforeIndexWrite: async () => {
          if (fault !== null) throw new Error(fault);
        },
      },
    });
    try {
      await load(surface, SOURCE);
      const first = await save(surface, { base_revision: 0, label: "Studio Walk", clip: "walk" });
      const payload = join(
        surface.root,
        ".animator",
        "motion-library",
        "payloads",
        `${first.id}.json`,
      );
      const stored = await readFile(payload, "utf8");
      // A different open document makes the replacement payload differ, so a
      // restored file is distinguishable from the bytes the fault left behind.
      const targetRevision = await load(surface, TARGET);

      fault = "injected index write failure";
      const replaced = bodyOf(
        await surface.library({
          action: "save",
          base_revision: targetRevision,
          label: "Studio Walk",
          clip: "idle",
          overwrite: true,
          expected_updated_at: first.updated_at,
        }),
      );
      assert.equal(replaced.ok, false);
      assert.equal(replaced.error.code, "library_error");
      assert.equal(await readFile(payload, "utf8"), stored, "the replaced payload is restored");

      fault = "injected index write failure";
      const added = bodyOf(
        await surface.library({
          action: "save",
          base_revision: targetRevision,
          label: "Injected",
          clip: "idle",
          id: "injected-fault",
        }),
      );
      assert.equal(added.ok, false);
      assert.equal(added.error.code, "library_error");
      assert.deepEqual(
        (await payloadsOf(surface.root)).sort(),
        [`${first.id}.json`],
        "the payload of a failed new entry is removed",
      );

      fault = null;
      const listed = bodyOf(await surface.library({ action: "list" }));
      assert.equal(listed.total, 1);
      assert.equal(listed.entries[0].clip_id, "walk");
      assert.equal(listed.entries[0].updated_at, first.updated_at);
      const read = bodyOf(
        await surface.library({ action: "read", id: first.id, include_document: true }),
      );
      assert.equal(read.ok, true);
      assert.ok(read.document.ron.includes("source_rig"), "the stored source text survived");

      const retried = await save(surface, {
        base_revision: targetRevision,
        label: "Studio Walk",
        clip: "idle",
        overwrite: true,
        expected_updated_at: first.updated_at,
      });
      assert.ok(retried.updated_at > first.updated_at);
      assert.equal(bodyOf(await surface.library({ action: "list" })).total, 1);
    } finally {
      await surface.close();
    }
  });

  test("transfers only the selected source joints, matching the editor", async () => {
    const surface = await open();
    try {
      const rows = [...SOURCE_NODES, ["antenna", "Antenna", "root"]];
      const extraSource = document({
        name: "extra_source",
        nodes: rows,
        clip: "walk",
        tracks: Object.fromEntries(
          rows.map(([id]) => [id, { rotation: rotationKeys([0, 0.3]) }]),
        ),
      });
      await load(surface, extraSource);
      const entry = await save(surface, { base_revision: 0, label: "Partial", clip: "walk" });
      await load(surface, TARGET);

      const whole = bodyOf(
        await surface.library({ action: "apply", base_revision: 0, id: entry.id, target_clip: "whole" }),
      );
      assert.equal(whole.ok, false, "the antenna has no counterpart in a full-body transfer");
      assert.equal(whole.error.code, "retarget_error");

      const partial = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 0,
          id: entry.id,
          target_clip: "arms",
          included_nodes: ["upper_arm.L"],
        }),
      );
      assert.equal(partial.ok, true, JSON.stringify(partial));
      assert.equal(partial.revision, 1);
      assert.equal(partial.included, 1);
      assert.equal(partial.partial, true);
      assert.equal(partial.mapped, 2, "the selection and its parent are mapped for hierarchy");
      assert.deepEqual(partial.unmatched, [], "joints outside the selection are not reported");
      const arms = bodyOf(await surface.call("animator_inspect", { mode: "snapshot" })).document.clips[1];
      assert.deepEqual(arms.transform_tracks.map((track) => track.node), ["left_arm"]);

      const descendant = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 1,
          id: entry.id,
          target_clip: "forearm",
          included_nodes: ["forearm.L"],
        }),
      );
      assert.equal(descendant.ok, true, JSON.stringify(descendant));
      assert.equal(descendant.mapped, 3, "selected joint, its parent and the root are mapped");
      const forearm = bodyOf(await surface.call("animator_inspect", { mode: "snapshot" })).document.clips[2];
      assert.deepEqual(forearm.transform_tracks.map((track) => track.node), ["left_forearm"]);

      const outside = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 2,
          id: entry.id,
          target_clip: "outside",
          included_nodes: ["upper_arm.L"],
          node_map: { antenna: "root" },
        }),
      );
      assert.equal(outside.error.code, "invalid_argument");
      assert.equal(outside.revision, 2, "a refused partial transfer writes nothing");

      const empty = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 2,
          id: entry.id,
          target_clip: "empty",
          included_nodes: [],
        }),
      );
      assert.equal(empty.ok, false);
      assert.equal(empty.revision, 2);
      assert.equal(empty.error.code, "retarget_error");
      assert.equal(empty.error.kind, "empty_included_nodes");

      const duplicate = bodyOf(
        await surface.library({
          action: "apply",
          base_revision: 2,
          id: entry.id,
          target_clip: "duplicate",
          included_nodes: ["upper_arm.L", "upper_arm.L"],
        }),
      );
      assert.equal(duplicate.ok, false);
      assert.equal(duplicate.error.code, "retarget_error");
      assert.equal(duplicate.error.kind, "duplicate_included_node");
      assert.equal(duplicate.revision, 2);
    } finally {
      await surface.close();
    }
  });
});

// The suggestion helper is exported so its tiers stay checkable without a
// document, exactly like the editor's own unit tests.
describe("joint mapping suggestions", () => {
  test("maps by id, then name, then role, and never crosses sides", () => {
    const suggestion = suggestJointMap(
      [
        { id: "root", name: "Root" },
        { id: "upper_arm.L", name: "Upper Arm L" },
        { id: "upper_arm.R", name: "Upper Arm R" },
        { id: "antenna", name: "Antenna" },
      ],
      [
        { id: "root", name: "Root" },
        { id: "left_arm", name: "Left Arm" },
        { id: "right_arm", name: "Right Arm" },
      ],
    );
    assert.deepEqual(suggestion.map, {
      root: "root",
      "upper_arm.L": "left_arm",
      "upper_arm.R": "right_arm",
    });
    assert.deepEqual(suggestion.unmatched, ["antenna"]);
    assert.deepEqual(suggestion.rejected, []);
  });

  test("keeps an ambiguous target unassigned and reports the conflict", () => {
    const suggestion = suggestJointMap(
      [
        { id: "spine", name: "Spine" },
        { id: "chest", name: "Chest" },
      ],
      [{ id: "torso", name: "Torso" }],
    );
    assert.deepEqual(suggestion.map, {});
    assert.deepEqual(suggestion.unmatched, ["spine", "chest"]);
    assert.deepEqual(suggestion.conflicts, [{ target: "torso", sources: ["spine", "chest"] }]);
  });

  test("rejects an explicit target that does not exist", () => {
    const suggestion = suggestJointMap(
      [{ id: "root", name: "Root" }, { id: "antenna", name: "Antenna" }],
      [{ id: "root", name: "Root" }],
      { overrides: { antenna: "missing" } },
    );
    assert.deepEqual(suggestion.map, { root: "root" });
    assert.deepEqual(suggestion.rejected, [
      { source: "antenna", target: "missing", reason: "target-unavailable" },
    ]);
    assert.deepEqual(suggestion.unmatched, ["antenna"]);
  });
});
