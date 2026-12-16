// Focused standalone MCP checks for the sparse mesh deformation command surface.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly document store: `animator_apply` routes
// set_mesh_deform_key, move_mesh_deform_key and remove_mesh_deform_key into the
// Rust store, and `animator_inspect` in snapshot mode reports the serialized
// track, revision and undo state exactly as a client receives them.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, test } from "node:test";

import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const orbitJson = await readFile(join(repoRoot, "animator/editor/demo/orbit.json"), "utf8");

const envelope = (result) => JSON.parse(result.content[0].text);

const SLOT = "slot.thigh.L";
const ATTACHMENT = "orbit.thigh.L";
const CLIP = "wave";

/// Orbit's first slot replaced by a four-vertex mesh attachment.
///
/// Mesh deformation tracks address the attachment directly; the owning slot is
/// resolved at sample time, so the command never names a slot.
const meshDocument = () => {
  const document = JSON.parse(orbitJson);
  document.schema_version = 2;
  const slot = document.skins[0].slots.find((candidate) => candidate.slot === SLOT);
  slot.attachments = [
    {
      id: ATTACHMENT,
      name: "Thigh Mesh",
      pivot: { offset: { x: 0, y: -19 }, rotation_rad: 0 },
      kind: {
        kind: "mesh",
        asset: "hero_body",
        vertices: [
          { x: -1, y: -1 },
          { x: 1, y: -1 },
          { x: 1, y: 1 },
          { x: -1, y: 1 },
        ],
        uvs: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
        triangles: [
          [0, 1, 2],
          [0, 2, 3],
        ],
        bone_influences: [
          { bone: "thigh.L", weights: [1, 1, 0.5, 0.5] },
          { bone: "shin.L", weights: [0, 0, 0.5, 0.5] },
        ],
      },
    },
  ];
  return JSON.stringify(document);
};

const clipOf = (snapshot) => snapshot.document.clips.find((clip) => clip.id === CLIP);

const trackOf = (snapshot) =>
  (clipOf(snapshot).mesh_deform_tracks ?? []).find((track) => track.attachment === ATTACHMENT);

const offsetsAt = (snapshot, timeS) => {
  const track = trackOf(snapshot);
  const key = track?.keys.find((candidate) => candidate.time_s === timeS);
  return key === undefined ? undefined : key.offsets.map((entry) => [entry.vertex, entry.offset]);
};

const off = (vertex, x, y) => ({ vertex, offset: { x, y } });

describe("standalone mesh deformation commands", () => {
  let tools;

  before(async () => {
    tools = await createStandalone();
  });

  after(async () => {
    await tools.close();
  });

  beforeEach(async () => {
    const opened = envelope(await tools.call("animator_open", { content: meshDocument() }));
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const inspect = async () => {
    const result = await tools.call("animator_inspect", { mode: "snapshot" });
    assert.equal(result.isError, false);
    return envelope(result);
  };

  const apply = async (baseRevision, command) =>
    envelope(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const move = (fromTimeS, toTimeS) => ({
    type: "move_mesh_deform_key",
    clip: CLIP,
    attachment: ATTACHMENT,
    from_time_s: fromTimeS,
    to_time_s: toTimeS,
  });

  const remove = (timeS) => ({
    type: "remove_mesh_deform_key",
    clip: CLIP,
    attachment: ATTACHMENT,
    time_s: timeS,
  });

  test("set_mesh_deform_key creates a geometry-bound track and merges sparse vertices", async () => {
    assert.deepEqual(
      await apply(0, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 0.0,
        offsets: [off(1, 0.5, 1.0)],
        interpolation: { mode: "stepped" },
      }),
      { ok: true, revision: 1 },
    );

    let track = trackOf(await inspect());
    assert.equal(track.attachment, ATTACHMENT);
    assert.deepEqual(
      track.geometry.vertices,
      [
        { x: -1, y: -1 },
        { x: 1, y: -1 },
        { x: 1, y: 1 },
        { x: -1, y: 1 },
      ],
    );
    assert.deepEqual(track.geometry.triangles, [
      [0, 1, 2],
      [0, 2, 3],
    ]);

    assert.deepEqual(
      await apply(1, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 1.0,
        offsets: [off(0, 1.0, 0.0), off(3, -2.0, 3.0)],
      }),
      { ok: true, revision: 2 },
    );
    // A later write at the first time touches only vertex 2 and keeps the
    // authored vertex 1 offset and stepped easing.
    assert.deepEqual(
      await apply(2, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 0.0,
        offsets: [off(2, 0.25, -0.5)],
      }),
      { ok: true, revision: 3 },
    );

    const snapshot = await inspect();
    track = trackOf(snapshot);
    assert.deepEqual(
      track.keys.map((key) => key.time_s),
      [0.0, 1.0],
    );
    assert.deepEqual(track.keys[0].interpolation, { mode: "stepped" });
    assert.deepEqual(track.keys[1].interpolation, { mode: "linear" });
    assert.deepEqual(offsetsAt(snapshot, 0.0), [
      [1, { x: 0.5, y: 1.0 }],
      [2, { x: 0.25, y: -0.5 }],
    ]);
    assert.deepEqual(offsetsAt(snapshot, 1.0), [
      [0, { x: 1.0, y: 0.0 }],
      [3, { x: -2.0, y: 3.0 }],
    ]);
  });

  test("empty upserts and explicit zeros never erase unselected offsets", async () => {
    assert.deepEqual(
      await apply(0, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 0.0,
        offsets: [off(1, 0.5, 1.0), off(2, -1.0, 0.0)],
      }),
      { ok: true, revision: 1 },
    );

    // An empty upsert at an existing key must not drop the authored offsets.
    assert.deepEqual(
      await apply(1, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 0.0,
        offsets: [],
      }),
      { ok: true, revision: 2 },
    );
    assert.deepEqual(offsetsAt(await inspect(), 0.0), [
      [1, { x: 0.5, y: 1.0 }],
      [2, { x: -1.0, y: 0.0 }],
    ]);

    // An explicit per-vertex zero removes only that sparse entry.
    assert.deepEqual(
      await apply(2, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 0.0,
        offsets: [off(1, 0.0, 0.0)],
      }),
      { ok: true, revision: 3 },
    );
    assert.deepEqual(offsetsAt(await inspect(), 0.0), [[2, { x: -1.0, y: 0.0 }]]);

    // An all-zero key still exists: it serializes as a key with no offsets and
    // an empty payload at a new time creates the same state, not an empty track.
    assert.deepEqual(
      await apply(3, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 1.5,
        offsets: [],
      }),
      { ok: true, revision: 4 },
    );
    const snapshot = await inspect();
    const track = trackOf(snapshot);
    assert.equal(track.keys.length, 2);
    assert.deepEqual(track.keys[1], {
      time_s: 1.5,
      offsets: [],
      interpolation: { mode: "linear" },
    });
  });

  test("move preserves offsets and easing and rejects an occupied target time", async () => {
    const easing = {
      mode: "cubic_bezier",
      control1: { x: 0.1, y: 0.2 },
      control2: { x: 0.8, y: 0.9 },
    };
    assert.deepEqual(
      await apply(0, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 0.0,
        offsets: [off(1, 2.0, -3.0), off(2, 0.5, 0.5)],
        interpolation: easing,
      }),
      { ok: true, revision: 1 },
    );
    assert.deepEqual(
      await apply(1, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 1.0,
        offsets: [off(3, 4.0, 4.0)],
      }),
      { ok: true, revision: 2 },
    );
    assert.deepEqual(await apply(2, move(0.0, 0.5)), { ok: true, revision: 3 });

    let snapshot = await inspect();
    let track = trackOf(snapshot);
    assert.deepEqual(
      track.keys.map((key) => key.time_s),
      [0.5, 1.0],
    );
    assert.deepEqual(track.keys[0].interpolation, easing);
    assert.deepEqual(offsetsAt(snapshot, 0.5), [
      [1, { x: 2.0, y: -3.0 }],
      [2, { x: 0.5, y: 0.5 }],
    ]);

    // Moving onto an occupied time is rejected before anything is written.
    const rejected = await apply(3, move(0.5, 1.0));
    assert.equal(rejected.ok, false);
    assert.equal(rejected.revision, 3);
    assert.equal(rejected.error.code, "invalid_argument");
    assert.match(rejected.error.message, /already exists at time 1/);
    assert.deepEqual(
      trackOf(await inspect()).keys.map((key) => key.time_s),
      [0.5, 1.0],
    );

    // Moving onto the same time is a no-op success.
    assert.deepEqual(await apply(3, move(1.0, 1.0)), { ok: true, revision: 4 });
  });

  test("remove prunes the last key and a missing key is unknown", async () => {
    assert.equal((await apply(0, remove(0.0))).ok, false);
    assert.equal((await apply(0, remove(0.0))).error.code, "unknown_id");

    assert.deepEqual(
      await apply(0, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 0.0,
        offsets: [off(0, 1.0, 1.0)],
      }),
      { ok: true, revision: 1 },
    );
    assert.deepEqual(
      await apply(1, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 1.0,
        offsets: [off(0, 2.0, 2.0)],
      }),
      { ok: true, revision: 2 },
    );
    assert.deepEqual(await apply(2, remove(0.0)), { ok: true, revision: 3 });
    assert.deepEqual(
      trackOf(await inspect()).keys.map((key) => key.time_s),
      [1.0],
    );
    // The last key prunes the whole track: the schema rejects empty tracks.
    assert.deepEqual(await apply(3, remove(1.0)), { ok: true, revision: 4 });
    assert.equal(trackOf(await inspect()), undefined);
  });

  test("batched commands commit one revision and roll back on a later failure", async () => {
    const response = envelope(
      await tools.call("animator_apply", {
        base_revision: 0,
        commands: [
          {
            type: "set_mesh_deform_key",
            clip: CLIP,
            attachment: ATTACHMENT,
            time_s: 0.0,
            offsets: [off(0, 1.0, 1.0)],
          },
          {
            type: "set_mesh_deform_key",
            clip: CLIP,
            attachment: ATTACHMENT,
            time_s: 1.0,
            offsets: [off(1, 2.0, 2.0)],
          },
        ],
      }),
    );
    assert.deepEqual(response, { ok: true, revision: 1 });
    const applied = await inspect();
    assert.deepEqual(
      trackOf(applied).keys.map((key) => key.time_s),
      [0.0, 1.0],
    );

    // A later command fails, so no part of this batch is committed.
    const failed = envelope(
      await tools.call("animator_apply", {
        base_revision: 1,
        commands: [
          move(0.0, 0.5),
          {
            type: "set_mesh_deform_key",
            clip: CLIP,
            attachment: ATTACHMENT,
            time_s: 2.0,
            offsets: [off(9, 1.0, 1.0)],
          },
        ],
      }),
    );
    assert.equal(failed.ok, false);
    assert.equal(failed.revision, 1);
    assert.equal(failed.error.code, "invalid_argument");
    assert.match(failed.error.message, /outside the attachment's 4 vertices/);
    assert.deepEqual(await inspect(), applied);

    // One undo retracts the whole batch; redo restores both keys.
    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 1 })), {
      ok: true,
      revision: 2,
    });
    assert.equal(trackOf(await inspect()), undefined);
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    assert.deepEqual(
      trackOf(await inspect()).keys.map((key) => key.time_s),
      [0.0, 1.0],
    );
  });

  test("a stale base revision and an invalid attachment are rejected atomically", async () => {
    assert.deepEqual(
      await apply(0, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 0.0,
        offsets: [off(0, 1.0, 1.0)],
      }),
      { ok: true, revision: 1 },
    );
    const before = await inspect();

    const stale = await apply(0, {
      type: "set_mesh_deform_key",
      clip: CLIP,
      attachment: ATTACHMENT,
      time_s: 1.0,
      offsets: [off(1, 1.0, 1.0)],
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "stale_revision");
    assert.equal(stale.revision, 1);

    const unknown = await apply(1, {
      type: "set_mesh_deform_key",
      clip: CLIP,
      attachment: "orbit.missing",
      time_s: 1.0,
      offsets: [],
    });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error.code, "unknown_id");
    assert.equal(unknown.revision, 1);
    assert.deepEqual(await inspect(), before);
  });

  test("undo and redo restore the exact serialized sparse track", async () => {
    assert.deepEqual(
      await apply(0, {
        type: "set_mesh_deform_key",
        clip: CLIP,
        attachment: ATTACHMENT,
        time_s: 0.0,
        offsets: [off(2, 0.5, 0.5), off(0, 1.0, 0.0)],
      }),
      { ok: true, revision: 1 },
    );
    const afterFirst = await inspect();
    assert.deepEqual(offsetsAt(afterFirst, 0.0), [
      [0, { x: 1.0, y: 0.0 }],
      [2, { x: 0.5, y: 0.5 }],
    ]);

    assert.deepEqual(await apply(1, move(0.0, 1.5)), { ok: true, revision: 2 });
    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    assert.deepEqual(await inspect(), { ...afterFirst, revision: 3 });
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 3 })), {
      ok: true,
      revision: 4,
    });
    const redone = await inspect();
    assert.deepEqual(
      trackOf(redone).keys.map((key) => key.time_s),
      [1.5],
    );
    assert.deepEqual(offsetsAt(redone, 1.5), [
      [0, { x: 1.0, y: 0.0 }],
      [2, { x: 0.5, y: 0.5 }],
    ]);
  });
});
