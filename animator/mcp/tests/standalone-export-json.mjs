// Focused standalone MCP checks that the JSON export reopens as the same rig.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store, the real schema and the real
// runtime sampler an agent reaches over this surface. Each case samples
// reference poses, exports the document as JSON with `animator_export`, reopens
// that exact text with `animator_open`, and samples the poses again at the same
// clip times.
//
// Coverage:
//
//   1. the shipped Orbit project exports JSON, reopens with the same summary and
//      reproduces every reference pose at several times, and the reopened
//      document re-exports byte-identically;
//   2. an authored rig with constraints, a mask, a blend-mode slot, a spring
//      history and an inheritance flag reopens from JSON with the same poses at
//      several times, keeps its authored fields and re-exports identically;
//   3. the exported JSON text is still a closed schema, an appended unknown
//      field is refused without touching the loaded document, and export
//      argument validation is unchanged.
//
// Run with: node --test animator/mcp/tests/standalone-export-json.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const orbitRon = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");

/// Clip times the reference poses are taken at, so a drift between frames shows.
const ORBIT_TIMES = [0, 0.3, 0.75, 1.2];
const AUTHORED_TIMES = [0, 0.2, 0.45, 0.7, 1.0, 1.5];

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

/// Read a refusal envelope, which the composed tool marks as an error result.
const bodyOf = (result) => JSON.parse(result.content[0].text);

const transform = (translation, rotation_rad = 0, scale = { x: 1, y: 1 }) => ({
  translation,
  rotation_rad,
  scale,
});

const node = (id, parent, local, length = null) => ({
  id,
  name: id,
  parent,
  rest: local,
  local,
  length,
});

/// A schema v2 rig that mixes the sampling inputs: a local transform chain, an
/// additive slot, a mask, three animated channels over linear, stepped and cubic
/// segments, and spring, rotation-limit, two-bone IK, copy-transform and look-at
/// constraints.
const authoredDocument = () => ({
  schema_version: 2,
  name: "export_json_mcp",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: {
    nodes: [
      node("root", null, transform({ x: 0, y: 0 })),
      node("torso", "root", transform({ x: 0, y: 0 }), 1),
      node("chest", "torso", transform({ x: 0, y: 1 }, 0.1), 0.8),
      node("upper", "chest", transform({ x: 0.4, y: 0 }, 0.2), 0.9),
      node("fore", "upper", transform({ x: 0.9, y: 0 }, -0.2), 0.7),
      // The hand ignores the parent rotation, so the flag changes its pose.
      { ...node("hand", "fore", transform({ x: 0.7, y: 0 }, 0.3)), inherit_rotation: false },
      node("ik_target", "root", transform({ x: 1.1, y: 1.6 })),
    ],
  },
  slots: [
    {
      id: "chest_slot",
      name: "Chest",
      bone: "chest",
      layer: "front",
      default_attachment: "chest_rect",
      draw_order: 0,
      blend_mode: "additive",
    },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "chest_slot",
          attachments: [
            {
              id: "chest_rect",
              name: "Rect",
              pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
              kind: { kind: "rect", size: { x: 1, y: 0.5 } },
            },
          ],
        },
      ],
    },
  ],
  layers: [{ id: "front", name: "Front", visible: true, locked: false, mask: null }],
  masks: [
    {
      id: "upper_body",
      name: "Upper",
      nodes: ["chest", "upper", "fore", "hand"],
      slots: ["chest_slot"],
      invert: false,
    },
  ],
  clips: [
    {
      id: "wave",
      name: "Wave",
      duration_s: 1.5,
      looping: true,
      mask: null,
      transform_tracks: [
        {
          node: "chest",
          translation: [],
          rotation: [
            { time_s: 0, value: 0, interpolation: { mode: "linear" } },
            {
              time_s: 0.75,
              value: 0.5,
              interpolation: {
                mode: "cubic_bezier",
                control1: { x: 0.4, y: 0 },
                control2: { x: 0.6, y: 1 },
              },
            },
            { time_s: 1.5, value: -0.3, interpolation: { mode: "linear" } },
          ],
          scale: [],
        },
        {
          node: "upper",
          translation: [
            { time_s: 0, value: { x: 0, y: 0 }, interpolation: { mode: "linear" } },
            { time_s: 1.5, value: { x: 0.2, y: 0.3 }, interpolation: { mode: "linear" } },
          ],
          rotation: [
            { time_s: 0, value: 0, interpolation: { mode: "stepped" } },
            { time_s: 0.6, value: 0.9, interpolation: { mode: "linear" } },
          ],
          scale: [],
        },
        {
          node: "fore",
          translation: [],
          rotation: [
            { time_s: 0, value: 0.4, interpolation: { mode: "linear" } },
            { time_s: 1.5, value: -0.6, interpolation: { mode: "linear" } },
          ],
          scale: [],
        },
      ],
      attachment_tracks: [],
      draw_order_tracks: [],
      influence_tracks: [],
    },
  ],
  poses: [],
  constraints: [
    {
      id: "spring",
      name: "spring",
      enabled: true,
      kind: {
        kind: "spring_bone",
        node: "hand",
        stiffness: 12,
        damping: 0.6,
        gravity: { x: 0, y: -9.8 },
        max_offset: 2,
        history: {
          capacity: 16,
          samples: [{ time_s: 0, offset: { x: 0.01, y: 0 }, velocity: { x: 0, y: 0.5 } }],
        },
      },
    },
    {
      id: "limit",
      name: "limit",
      enabled: true,
      kind: { kind: "rotation_limit", node: "upper", min_rad: -0.5, max_rad: 0.25 },
    },
    {
      id: "ik",
      name: "ik",
      enabled: true,
      kind: {
        kind: "two_bone_ik",
        root: "chest",
        mid: "upper",
        tip: "fore",
        target: "ik_target",
        pole: null,
      },
    },
    {
      id: "copy",
      name: "copy",
      enabled: true,
      kind: {
        kind: "copy_transform",
        source: "chest",
        target: "torso",
        coefficients: { rotation: 0.5 },
      },
    },
    {
      id: "look",
      name: "look",
      enabled: true,
      kind: { kind: "look_at", node: "hand", target: { x: 2, y: 3 }, max_angle_rad: 0.5 },
    },
  ],
});

describe("standalone JSON export round trip", () => {
  let store;
  let tools;

  before(async () => {
    store = await createStandalone();
    tools = composeTargets(store);
  });

  after(async () => {
    await tools.close();
  });

  const open = async (content) => envelopeOf(await tools.call("animator_open", { content }));

  const sampleAt = (clip, skin, timeS) =>
    tools
      .call("animator_sample", { clip, skin, time_s: timeS })
      .then((result) => JSON.stringify(envelopeOf(result).sample));

  /// The reference poses as `clip @ time` keys, taken before the export.
  const referencePoses = async (clipIds, skin, times) => {
    const poses = new Map();
    for (const clip of clipIds) {
      for (const time of times) {
        poses.set(`${clip} @ ${time}s`, await sampleAt(clip, skin, time));
      }
    }
    return poses;
  };

  const comparePoses = async (reference, skin, times) => {
    for (const [label, pose] of reference) {
      const [clip, time] = label.split(" @ ");
      const timeS = Number(time.slice(0, -1));
      assert.ok(times.includes(timeS));
      assert.equal(await sampleAt(clip, skin, timeS), pose, label);
    }
  };

  test("the shipped Orbit project reopens from JSON with the same poses", async () => {
    const opened = await open(orbitRon);
    assert.equal(opened.format, "ron");
    const clipIds = opened.summary.clip_ids;
    assert.equal(clipIds.length, 2);

    const reference = await referencePoses(clipIds, "orbit", ORBIT_TIMES);
    assert.equal(reference.size, clipIds.length * ORBIT_TIMES.length);
    // Adjacent frames differ, so equal poses afterwards are a real statement.
    assert.ok(new Set([...reference.values()]).size > ORBIT_TIMES.length);
    const before = envelopeOf(await tools.call("animator_inspect", {}));

    const exported = envelopeOf(await tools.call("animator_export", { format: "json" }));
    assert.deepEqual(Object.keys(exported), ["document", "format", "ok", "revision"]);
    assert.equal(exported.format, "json");
    assert.equal(exported.revision, before.revision);
    const parsed = JSON.parse(exported.document);
    assert.equal(parsed.schema_version, 2);
    assert.deepEqual(parsed.clips.map((clip) => clip.id), clipIds);

    const reopened = await open(exported.document);
    assert.equal(reopened.ok, true);
    assert.equal(reopened.format, "json");
    assert.equal(reopened.revision, 0);
    assert.deepEqual(reopened.summary, before.summary);

    await comparePoses(reference, "orbit", ORBIT_TIMES);

    // The reopened document is the same document: exporting again is identical.
    const again = envelopeOf(await tools.call("animator_export", { format: "json" }));
    assert.equal(again.document, exported.document);
  });

  test("an authored rig reopens from JSON with the same poses and fields", async () => {
    const opened = await open(JSON.stringify(authoredDocument()));
    assert.equal(opened.format, "json");

    const reference = await referencePoses(["wave"], "default", AUTHORED_TIMES);
    assert.ok(new Set([...reference.values()]).size > 1);

    const exported = envelopeOf(await tools.call("animator_export", { format: "json" }));
    assert.equal(exported.format, "json");
    const reopened = await open(exported.document);
    assert.equal(reopened.ok, true);
    assert.equal(reopened.summary.node_count, 7);
    assert.deepEqual(reopened.summary.clip_ids, ["wave"]);

    await comparePoses(reference, "default", AUTHORED_TIMES);

    // Authored fields survive the round trip with their canonical spelling.
    const roundTripped = envelopeOf(await tools.call("animator_export", { format: "json" }));
    assert.equal(roundTripped.document, exported.document);
    const document = JSON.parse(roundTripped.document);
    assert.equal(document.slots[0].blend_mode, "additive");
    assert.equal(document.masks[0].nodes.length, 4);
    const hand = document.skeleton.nodes.find((entry) => entry.id === "hand");
    assert.equal(hand.inherit_rotation, false);
    const spring = document.constraints.find((entry) => entry.id === "spring");
    assert.deepEqual(spring.kind.history, {
      capacity: 16,
      samples: [{ time_s: 0, offset: { x: 0.01, y: 0 }, velocity: { x: 0, y: 0.5 } }],
    });
    // A unit spring mass is omitted; copy coefficients spell every channel
    // out, which is already the canonical form of the authored inputs.
    assert.equal(Object.hasOwn(spring.kind, "mass"), false);
    assert.deepEqual(
      document.constraints.find((entry) => entry.id === "copy").kind.coefficients,
      { translation_x: 1, translation_y: 1, rotation: 0.5, scale_x: 1, scale_y: 1 },
    );
    assert.deepEqual(Object.keys(document.constraints[2].kind).sort(), [
      "kind",
      "mid",
      "pole",
      "root",
      "target",
      "tip",
    ]);
  });

  test("the exported JSON stays a closed schema and keeps export args checked", async () => {
    const opened = await open(orbitRon);
    assert.equal(opened.ok, true);
    const exported = envelopeOf(await tools.call("animator_export", { format: "json" }));

    // Appending an unknown member to the exported document is refused, so the
    // export text is a closed-schema document and not an open bag.
    const tampered = exported.document.replace(
      /("schema_version": \d+,)/,
      '$1\n  "unknown_field": true,',
    );
    assert.notEqual(tampered, exported.document);
    const refused = bodyOf(await tools.call("animator_open", { content: tampered }));
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "parse_error");
    assert.match(refused.error.message, /unknown field `unknown_field`/);

    // The refused open left the previously loaded document in place.
    const current = envelopeOf(await tools.call("animator_inspect", {}));
    assert.equal(current.revision, 0);
    assert.equal(current.summary.clip_count, 2);
    assert.equal(
      envelopeOf(await tools.call("animator_export", { format: "json" })).document,
      exported.document,
    );

    // Export argument validation is unchanged: unknown fields and unknown
    // formats are refused as `parse_error` without touching the revision.
    for (const [args, pattern] of [
      [{ format: "json", pretty: true }, /parse arguments: unknown field `pretty`/],
      [{ format: "yaml" }, /unknown variant `yaml`/],
    ]) {
      const result = await tools.call("animator_export", args);
      assert.equal(result.isError, true, JSON.stringify(args));
      const body = bodyOf(result);
      assert.equal(body.ok, false);
      assert.equal(body.error.code, "parse_error");
      assert.match(body.error.message, pattern);
      assert.equal(
        envelopeOf(await tools.call("animator_export", { format: "json" })).document,
        exported.document,
      );
    }
  });
});
