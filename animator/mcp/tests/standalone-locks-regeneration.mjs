// Standalone MCP checks for a manual correction made in a locked range while an
// agent regenerates motion.
//
// The browser session and this stdio surface share the same document store, so
// these checks use the committed WebAssembly package and the same lock guard the
// editor reaches through the bridge. They separate the three protections that
// are easy to confuse:
//
//   * a time-range lock protects authored key times only, so a value edit at an
//     already keyed in-range time is a manual correction the agent may not undo,
//     while regenerating that interval is refused;
//   * a key lock protects the exact value and interpolation at one address, so
//     the same manual correction is refused until the key is unlocked;
//   * a track lock protects the whole clip/node track, so neither the locked key
//     nor an in-range sibling accepts a value edit.
//
// Every refusal is checked against a full snapshot and the revision, and the
// regeneration, undo and scoped selected edit are exercised on the same store.
//
// Run with: node --test animator/mcp/tests/standalone-locks-regeneration.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";

import { SCOPE_CLIP_ENV, composeScope } from "../scope.mjs";
import { createStandalone } from "../standalone.mjs";

const ORBIT_JSON = readFileSync(
  new URL("../../editor/demo/orbit.json", import.meta.url),
  "utf8",
);
const CLIP = "wave";
const NODE = "forearm.R";
const TIME = 0.75;
const RANGE = { clip: CLIP, start_s: 0.5, end_s: 1.0 };

const fixture = () => {
  const document = JSON.parse(ORBIT_JSON);
  const idle = structuredClone(document.clips[0]);
  idle.id = "idle";
  idle.name = "Idle";
  document.clips.push(idle);
  document.masks = [
    { id: "wave.mask", name: "arm", nodes: [NODE], slots: [], invert: false },
  ];
  document.clips[0].mask = "wave.mask";
  return document;
};

const bodyOf = (result) => JSON.parse(result.content[0].text);
const okOf = (result) => {
  const body = bodyOf(result);
  assert.equal(body.ok, true, result.content[0].text);
  return body;
};

const request = () => ({
  clip: CLIP,
  skin: "orbit",
  seed: 5,
  count: 2,
  key_interval_s: 0.5,
  channels: [
    {
      node: NODE,
      translation_units: { x: 0.15, y: 0 },
      rotation_rad: 0.1,
    },
  ],
  support: { node: NODE },
  sample_count: 21,
});

const bake = (start_s, end_s) => ({
  type: "bake_motion_variant",
  request: request(),
  variant: 0,
  start_s,
  end_s,
  fps: 20,
});

const keyframe = (node, time_s, value) => ({
  type: "set_keyframe",
  clip: CLIP,
  node,
  channel: "rotation",
  time_s,
  value,
  interpolation: { mode: "linear" },
});

const rotationTrack = (document, node = NODE) =>
  document.clips
    .find((clip) => clip.id === CLIP)
    .transform_tracks.find((track) => track.node === node).rotation;

const times = (keys) => keys.map((key) => key.time_s);
const valueAt = (keys, time_s) =>
  keys.find((key) => key.time_s === time_s).value;

describe("standalone locked range during agent regeneration", () => {
  let tools;
  let scoped;

  before(async () => {
    tools = await createStandalone();
    scoped = composeScope(tools, {
      mode: "standalone",
      env: { [SCOPE_CLIP_ENV]: CLIP },
    });
  });
  after(async () => {
    await tools.close();
  });

  const open = async (document = fixture()) => {
    const opened = okOf(
      await tools.call("animator_open", { content: JSON.stringify(document) }),
    );
    assert.equal(opened.revision, 0);
  };

  const snapshot = async () => {
    const body = okOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    return body.document;
  };

  const apply = async (base_revision, command, surface = tools) =>
    bodyOf(await surface.call("animator_apply", { base_revision, command }));

  test("a time-range lock allows a manual value correction and refuses the regeneration", async () => {
    await open();
    assert.deepEqual(await apply(0, { type: "set_locked_time_ranges", ranges: [RANGE] }), {
      ok: true,
      revision: 1,
    });
    const beforeManual = await snapshot();
    const protectedTimes = times(rotationTrack(beforeManual));
    assert.deepEqual(protectedTimes, [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);

    // A human corrects the value at an already keyed in-range time. The range
    // lock protects timing, not this value, so the correction is accepted.
    const corrected = await apply(1, keyframe(NODE, TIME, 0.333));
    assert.deepEqual(corrected, { ok: true, revision: 2 });
    const afterManual = await snapshot();
    const manualKeys = rotationTrack(afterManual);
    assert.deepEqual(times(manualKeys), protectedTimes, "the manual correction must keep key times exact");
    assert.equal(valueAt(manualKeys, TIME), 0.333);
    for (const key of manualKeys) {
      if (key.time_s !== TIME) {
        assert.deepEqual(
          key,
          beforeManual.clips
            .find((clip) => clip.id === CLIP)
            .transform_tracks.find((track) => track.node === NODE)
            .rotation.find((entry) => entry.time_s === key.time_s),
          `manual value correction must not touch ${key.time_s}s`,
        );
      }
    }

    // The agent preview regenerates the same variant without writing, then the
    // bake re-authors the interval across all transform channels. The protected
    // times make it a refusal, and the manual correction survives untouched.
    const preview = okOf(
      await tools.call("animator_variants", { request: request() }),
    );
    assert.equal(preview.revision, 2);
    assert.deepEqual(await snapshot(), afterManual);

    const refused = await apply(2, bake(0.5, 1.5));
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, 2);
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(
      refused.error.message,
      /is inside locked time range 0\.5\.\.=1 of clip wave; unlock it with set_locked_time_ranges/,
    );
    assert.deepEqual(await snapshot(), afterManual, "the refused regeneration must change nothing");

    // Undo only reverts the committed manual correction; the refused bake never
    // joined history.
    assert.deepEqual(okOf(await tools.call("animator_undo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    const undone = await snapshot();
    assert.deepEqual(rotationTrack(undone), rotationTrack(beforeManual));

    // Regenerating outside the protected range is allowed and keeps the
    // authored keys outside its interval exactly as they were.
    const outside = await apply(3, bake(1.5, 2.0));
    assert.equal(outside.ok, true, JSON.stringify(outside));
    assert.equal(outside.revision, 4);
    const regenerated = await snapshot();
    assert.deepEqual(times(rotationTrack(regenerated)).slice(0, 6), protectedTimes.slice(0, 6));
    assert.equal(valueAt(rotationTrack(regenerated), 0.25), valueAt(rotationTrack(undone), 0.25));
    assert.deepEqual(okOf(await tools.call("animator_undo", { base_revision: 4 })), {
      ok: true,
      revision: 5,
    });
    assert.deepEqual(await snapshot(), undone, "undo restores the pre-regeneration document");
  });

  test("key and track locks protect values while a range lock protects only timing", async () => {
    await open();
    assert.deepEqual(
      okOf(
        await tools.call("animator_apply", {
          base_revision: 0,
          commands: [
            { type: "set_locked_time_ranges", ranges: [RANGE] },
            {
              type: "set_locked_keys",
              keys: [{ clip: CLIP, node: NODE, channel: "rotation", time_s: TIME }],
            },
          ],
        }),
      ),
      { ok: true, revision: 1 },
    );
    const locked = await snapshot();

    const keyRefused = await apply(1, keyframe(NODE, TIME, 0.9));
    assert.equal(keyRefused.ok, false);
    assert.equal(keyRefused.revision, 1);
    assert.match(keyRefused.error.message, /is locked; unlock it with set_locked_keys/);
    assert.deepEqual(await snapshot(), locked);

    // The range lock alone would allow this; the exact key lock refuses it.
    assert.deepEqual(rotationTrack(locked).find((key) => key.time_s === TIME), {
      time_s: TIME,
      value: valueAt(rotationTrack(locked), TIME),
      interpolation: { mode: "stepped" },
    });

    // A sibling in the same locked range is still editable under the key lock.
    assert.deepEqual(await apply(1, keyframe(NODE, 0.5, 0.45)), {
      ok: true,
      revision: 2,
    });
    const sibling = await snapshot();
    assert.deepEqual(times(rotationTrack(sibling)), times(rotationTrack(locked)));
    assert.notEqual(valueAt(rotationTrack(sibling), TIME), 0.9);

    assert.deepEqual(await apply(2, { type: "set_locked_keys", keys: [] }), {
      ok: true,
      revision: 3,
    });
    assert.deepEqual(await apply(3, {
      type: "set_locked_tracks",
      tracks: [{ clip: CLIP, node: NODE }],
    }), { ok: true, revision: 4 });
    const trackLocked = await snapshot();
    for (const time_s of [0.5, TIME]) {
      const refused = await apply(4, keyframe(NODE, time_s, 0.77));
      assert.equal(refused.ok, false, `${time_s}s`);
      assert.equal(refused.revision, 4);
      assert.match(refused.error.message, /track "forearm\.R" of clip "wave" is locked/);
    }
    assert.deepEqual(await snapshot(), trackLocked, "track refusals change nothing");

    // Another node in the same clip stays editable while the track is locked.
    assert.deepEqual(await apply(4, keyframe("head", 0.5, 0.3)), {
      ok: true,
      revision: 5,
    });

    assert.deepEqual(await apply(5, { type: "set_locked_tracks", tracks: [] }), {
      ok: true,
      revision: 6,
    });
    assert.deepEqual(await apply(6, keyframe(NODE, TIME, 0.31)), {
      ok: true,
      revision: 7,
    });
    const afterUnlock = await snapshot();
    assert.equal(valueAt(rotationTrack(afterUnlock), TIME), 0.31);
    assert.deepEqual(times(rotationTrack(afterUnlock)), times(rotationTrack(trackLocked)));
  });

  test("a scoped selected edit follows the locks inside the authorized mask", async () => {
    await open();
    assert.deepEqual(await apply(0, { type: "set_locked_time_ranges", ranges: [RANGE] }), {
      ok: true,
      revision: 1,
    });
    const scopedEdit = (node, value = 0.4) => ({
      type: "apply_proposed_edits",
      edits: [
        { kind: "set", clip: CLIP, node, channel: "rotation", time_s: TIME, value },
      ],
      selections: [{ clip: CLIP, node, channels: ["rotation"], start_s: 0, end_s: 2 }],
    });
    const beforeScoped = await snapshot();

    const accepted = await apply(1, scopedEdit(NODE), scoped);
    assert.deepEqual(accepted, { ok: true, revision: 2 });
    const afterScoped = await snapshot();
    assert.deepEqual(times(rotationTrack(afterScoped)), times(rotationTrack(beforeScoped)));
    assert.equal(valueAt(rotationTrack(afterScoped), TIME), 0.4);

    const outsideMask = await apply(2, scopedEdit("root", 0.1), scoped);
    assert.equal(outsideMask.ok, false);
    assert.equal(outsideMask.revision, 2);
    assert.equal(outsideMask.error.code, "out_of_scope");
    const otherClip = await apply(
      2,
      { ...scopedEdit(NODE), edits: [{ ...scopedEdit(NODE).edits[0], clip: "idle" }] },
      scoped,
    );
    assert.equal(otherClip.ok, false);
    assert.equal(otherClip.revision, 2);
    assert.equal(otherClip.error.code, "out_of_scope");
    assert.deepEqual(await snapshot(), afterScoped);

    // The scoped manual correction is one undo step, and redo replays it.
    assert.deepEqual(okOf(await tools.call("animator_undo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    assert.deepEqual(rotationTrack(await snapshot()), rotationTrack(beforeScoped));
    assert.deepEqual(okOf(await tools.call("animator_redo", { base_revision: 3 })), {
      ok: true,
      revision: 4,
    });
    assert.deepEqual(await snapshot(), afterScoped);

    // A key lock wins over the timing-only range lock for the same scoped edit.
    assert.deepEqual(await apply(4, {
      type: "set_locked_keys",
      keys: [{ clip: CLIP, node: NODE, channel: "rotation", time_s: TIME }],
    }), { ok: true, revision: 5 });
    const lockedScoped = await snapshot();
    const refused = await apply(5, scopedEdit(NODE, 0.55), scoped);
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, 5);
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(refused.error.message, /is locked; unlock it with set_locked_keys/);
    assert.deepEqual(await snapshot(), lockedScoped);

    assert.deepEqual(okOf(await tools.call("animator_undo", { base_revision: 5 })), {
      ok: true,
      revision: 6,
    });
    const unlocked = await snapshot();
    assert.deepEqual(unlocked, afterScoped);
    assert.deepEqual(await apply(6, scopedEdit(NODE, 0.55), scoped), {
      ok: true,
      revision: 7,
    });
  });
});
