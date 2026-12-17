//! Focused checks for the large-project benchmark generator.
//
// The benchmark's numbers are only meaningful if its project is a real
// validated document, so these tests open the generated content in the
// committed WebAssembly store and check the duplication claim the memory
// scenario reports. No timing is asserted here: absolute latency belongs to the
// machine and stays out of stable checks.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { createStandalone } from "../../mcp/standalone.mjs";
import { DEFAULT_WORKLOAD, buildLargeProject, geometryBytes } from "../project.mjs";

const small = {
  clips: 3,
  extraNodes: 4,
  meshes: 2,
  meshColumns: 3,
  meshRows: 2,
  keysPerMeshTrack: 2,
  transformKeys: 2,
};

const envelope = (result) => JSON.parse(result.content[0].text);

describe("large-project benchmark generator", () => {
  let tools;

  before(async () => {
    tools = await createStandalone();
  });

  after(async () => {
    await tools.close();
  });

  test("generated project opens in the real document store", async () => {
    const built = buildLargeProject(small);
    const opened = envelope(await tools.call("animator_open", { content: built.content }));
    assert.equal(opened.ok, true, JSON.stringify(opened).slice(0, 400));
    assert.equal(opened.summary.clip_count, small.clips);
    assert.equal(opened.summary.node_count, 12 + small.extraNodes);
    assert.equal(opened.summary.schema_version, 2);
  });

  test("every clip repeats the same geometry binding", async () => {
    const built = buildLargeProject(small);
    assert.equal(built.summary.duplicationFactor, small.clips);
    const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    const tracks = snapshot.document.clips.flatMap((clip) => clip.mesh_deform_tracks ?? []);
    assert.equal(tracks.length, small.clips * small.meshes);
    const meshes = new Map();
    for (const slot of snapshot.document.skins[0].slots) {
      for (const attachment of slot.attachments) {
        if (attachment.kind.kind === "mesh") meshes.set(attachment.id, attachment.kind);
      }
    }
    for (const track of tracks) {
      const mesh = meshes.get(track.attachment);
      assert.ok(mesh, `missing mesh ${track.attachment}`);
      assert.deepEqual(track.geometry.vertices, mesh.vertices);
      assert.deepEqual(track.geometry.triangles, mesh.triangles);
    }
    const single = [...meshes.values()].reduce(
      (total, mesh) => total + geometryBytes({ vertices: mesh.vertices, triangles: mesh.triangles }),
      0,
    );
    assert.equal(built.summary.singleGeometryBytes, single);
    assert.equal(built.summary.duplicatedGeometryBytes, single * small.clips);
  });

  test("default workload stays bounded and deterministic", () => {
    const first = buildLargeProject();
    const second = buildLargeProject();
    assert.equal(first.content, second.content);
    assert.equal(first.summary.workload.clips, DEFAULT_WORKLOAD.clips);
    assert.ok(first.summary.meshTracks <= 512, "bounded mesh tracks");
    assert.ok(Buffer.byteLength(first.content, "utf8") <= 4 * 1024 * 1024, "bounded document");
  });
});
