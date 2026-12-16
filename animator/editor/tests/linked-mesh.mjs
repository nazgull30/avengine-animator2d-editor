// Node acceptance for v3 linked meshes through the shipped WASM package.
//
//   node --test tests/linked-mesh.mjs
//
// Guards the editor-facing contract added for linked draws:
//   1. `mesh_json` reports the link as the target id and its concrete source
//      as `source_attachment`, with the link's own asset, region and pivot;
//   2. two skins of one slot draw the same shared geometry with different
//      textures, and switching skins changes the target id, not the geometry;
//   3. linking and detaching through the document commands keeps weight locks;
//   4. exporting and reopening the project preserves the linked document.
// It drives the committed `animator/crates/wasm/pkg` package: no browser, no
// Cargo and no build.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");

let wasmPackage = null;
async function loadWasmPackage() {
  if (wasmPackage) return wasmPackage;
  const js = join(pkgDir, "avengine_animator_wasm.js");
  let bytes;
  try {
    bytes = await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
  } catch {
    throw new Error(
      `Missing generated WASM package at ${pkgDir}. ` +
        "Build it with animator/crates/wasm/build.sh first.",
    );
  }
  const module = await import(pathToFileURL(js).href);
  module.initSync({ module: bytes });
  wasmPackage = module;
  return module;
}

function envelope(text) {
  const parsed = JSON.parse(text);
  if (!parsed.ok) {
    throw new Error(`${parsed.error?.code}: ${parsed.error?.message}`);
  }
  return parsed;
}

const point = (x, y) => ({ x, y });
const rest = (x, y) => ({ translation: point(x, y), rotation_rad: 0, scale: point(1, 1) });
const pivot = (x, y) => ({ offset: point(x, y), rotation_rad: 0 });

function document({ linked = true } = {}) {
  const mesh = {
    id: "cloth_mesh",
    name: "Cloth Mesh",
    pivot: pivot(0, 0),
    kind: {
      kind: "mesh",
      asset: "atlas",
      region: [0, 0, 4, 4],
      vertices: [point(0, 0), point(2, 0), point(0, 2)],
      uvs: [point(0, 1), point(1, 1), point(0, 0)],
      triangles: [[0, 1, 2]],
      bone_influences: [{ bone: "root", weights: [1, 1, 1] }],
      bone_weight_locks: [{ bone: "root", vertices: [0, 2] }],
    },
  };
  const baseSkin = { id: "default", name: "Default", slots: [{ slot: "cloth", attachments: [mesh] }] };
  const altSkin = linked
    ? {
        id: "alt",
        name: "Alt",
        slots: [
          {
            slot: "cloth",
            attachments: [
              {
                id: "cloth_link",
                name: "Cloth Link",
                pivot: pivot(3, 0),
                kind: { kind: "linked_mesh", source: "cloth_mesh", asset: "cloth_alt", region: [8, 0, 4, 4] },
              },
            ],
          },
        ],
      }
    : { id: "alt", name: "Alt", slots: [{ slot: "cloth", attachments: [] }] };
  return {
    schema_version: 3,
    name: "linked_mesh",
    units: { pixels_per_unit: 1 },
    skeleton: {
      nodes: [
        { id: "root", name: "Root", parent: null, rest: rest(0, 0), local: rest(0, 0), length: null },
      ],
    },
    clips: linked
      ? [
          {
            id: "switch",
            name: "Switch",
            duration_s: 1,
            looping: false,
            mask: null,
            transform_tracks: [],
            attachment_tracks: [
              { slot: "cloth", keys: [{ time_s: 0, attachment: "cloth_link" }] },
            ],
            draw_order_tracks: [],
            events: [],
          },
        ]
      : [],
    slots: [
      { id: "cloth", name: "Cloth", bone: "root", layer: "base", default_attachment: "cloth_mesh", draw_order: 0 },
    ],
    skins: [baseSkin, altSkin],
    default_skin: "default",
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  };
}

async function open(json) {
  const pkg = await loadWasmPackage();
  const backend = new pkg.Animator();
  envelope(backend.load_json(JSON.stringify(json)));
  return {
    backend,
    snapshot: () => envelope(backend.snapshot_json()).document,
    mesh: (skin, clip = "switch") =>
      envelope(backend.mesh_json(JSON.stringify({ clip, pose: null, skin, time_s: 0 }))).meshes,
    apply: (revision, command) =>
      envelope(backend.apply_command_json(JSON.stringify({ base_revision: revision, command }))),
  };
}

function position(mesh, index) {
  const { x, y } = mesh.positions[index];
  return [x, y];
}

test("linked draws report target identity, source geometry and own artwork", async () => {
  const { mesh } = await open(document());
  const [linked] = mesh("alt");
  assert.equal(linked.attachment, "cloth_link", "target identity is the link");
  assert.equal(linked.source_attachment, "cloth_mesh", "canonical source is reported");
  assert.equal(linked.asset, "cloth_alt", "linked texture comes from the link");
  assert.deepEqual(linked.region, [8, 0, 4, 4]);
  // The link keeps its own pivot, so the shared rest vertex moves by 3 units.
  assert.deepEqual(position(linked, 0), [3, 0]);
  assert.deepEqual(position(linked, 1), [5, 0]);
  const [concrete] = mesh("default", null);
  assert.equal(concrete.attachment, "cloth_mesh");
  assert.equal(concrete.source_attachment, "cloth_mesh");
  assert.equal(concrete.asset, "atlas");
  assert.deepEqual(concrete.positions, linked.positions.map((p, i) => ({ x: p.x - 3, y: p.y })));
});

test("detaching keeps the link id, pivot, artwork and weight locks", async () => {
  const { backend, apply, mesh, snapshot } = await open(document());
  apply(0, { type: "detach_linked_mesh_attachment", slot: "cloth", attachment: "cloth_link" });
  const detached = snapshot();
  assert.equal(detached.schema_version, 3);
  const attachment = detached.skins.find((skin) => skin.id === "alt").slots[0].attachments[0];
  assert.equal(attachment.id, "cloth_link");
  assert.deepEqual(attachment.pivot, pivot(3, 0));
  assert.equal(attachment.kind.kind, "mesh");
  assert.equal(attachment.kind.asset, "cloth_alt");
  assert.deepEqual(attachment.kind.region, [8, 0, 4, 4]);
  assert.deepEqual(attachment.kind.bone_influences, [{ bone: "root", weights: [1, 1, 1] }]);
  assert.deepEqual(attachment.kind.bone_weight_locks, [{ bone: "root", vertices: [0, 2] }]);
  const [linked] = mesh("alt");
  assert.equal(linked.attachment, "cloth_link");
  assert.equal(linked.source_attachment, "cloth_link", "detached mesh is its own source");
  assert.deepEqual(position(linked, 0), [3, 0]);
  assert.equal(envelope(backend.snapshot_json()).revision, 1);
});

test("creating a link from a v2 document in another skin renders the source", async () => {
  const source = document({ linked: false });
  source.schema_version = 2;
  const { apply, snapshot } = await open(source);
  apply(0, {
    type: "create_linked_mesh_attachment",
    source: "cloth_mesh",
    skin: "alt",
    id: "cloth_link",
    name: "Cloth Link",
    asset: "cloth_alt",
    region: [8, 0, 4, 4],
  });
  assert.equal(snapshot().schema_version, 3, "a link upgrades the document to v3");
  const link = snapshot().skins.find((skin) => skin.id === "alt").slots[0].attachments[0];
  assert.equal(link.id, "cloth_link");
  assert.equal(link.kind.kind, "linked_mesh");
  assert.equal(link.kind.source, "cloth_mesh");
  assert.equal(link.kind.asset, "cloth_alt");
  assert.deepEqual(link.kind.region, [8, 0, 4, 4]);
});

test("export and reopen preserve linked meshes and their locks", async () => {
  const { backend, mesh } = await open(document());
  const exported = envelope(backend.export_json());
  assert.equal(exported.format, "json");
  const reopened = await open(JSON.parse(exported.document));
  const [before] = mesh("alt");
  const [after] = reopened.mesh("alt");
  assert.deepEqual(after, before);
  const locks = reopened.snapshot().skins[0].slots[0].attachments[0].kind.bone_weight_locks;
  assert.deepEqual(locks, [{ bone: "root", vertices: [0, 2] }]);
});
