// Round-trip one clip-level sparse mesh deformation track together with a
// persistently locked mesh through the shipped WebAssembly package. The same
// document proves the two features coexist on one mesh, that both survive the
// browser wire unchanged, and that a deformation track addressing stale
// geometry is rejected by the editor's own validator. Usage:
//   node mesh_deform_roundtrip.mjs <pkg-dir>
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [, , pkgDir] = process.argv;
if (!pkgDir) {
  throw Error("usage: node mesh_deform_roundtrip.mjs <pkg-dir>");
}

const moduleUrl = pathToFileURL(join(pkgDir, "avengine_animator_wasm.js")).href;
const wasmBytes = await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
const { default: init, Animator } = await import(moduleUrl);
await init({ module_or_path: wasmBytes });

const parse = (text) => JSON.parse(text);
const assert = (condition, message) => {
  if (!condition) throw Error(message);
};

const VERTICES = [
  { x: 0.0, y: 0.0 },
  { x: 1.0, y: 0.0 },
  { x: 1.0, y: 1.0 },
  { x: 0.0, y: 1.0 },
];
const TRIANGLES = [
  [0, 1, 2],
  [0, 2, 3],
];
const UVS = [
  { x: 0.0, y: 1.0 },
  { x: 1.0, y: 1.0 },
  { x: 1.0, y: 0.0 },
  { x: 0.0, y: 0.0 },
];

/// v2 document with a four-vertex quad mesh that carries both rest-pose bone
/// influences and persistent weight locks, plus one clip with sparse offsets.
const documentJson = () =>
  JSON.stringify({
    schema_version: 2,
    name: "deform_locked",
    units: { pixels_per_unit: 1.0 },
    skeleton: {
      nodes: [
        {
          id: "root",
          name: "Root",
          parent: null,
          rest: {
            translation: { x: 0.0, y: 0.0 },
            rotation_rad: 0.0,
            scale: { x: 1.0, y: 1.0 },
          },
          local: {
            translation: { x: 0.0, y: 0.0 },
            rotation_rad: 0.0,
            scale: { x: 1.0, y: 1.0 },
          },
          length: null,
        },
        {
          id: "arm",
          name: "Arm",
          parent: "root",
          rest: {
            translation: { x: 0.5, y: 0.0 },
            rotation_rad: 0.0,
            scale: { x: 1.0, y: 1.0 },
          },
          local: {
            translation: { x: 0.5, y: 0.0 },
            rotation_rad: 0.0,
            scale: { x: 1.0, y: 1.0 },
          },
          length: 0.5,
        },
      ],
    },
    slots: [
      {
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: "body_mesh",
        draw_order: 0,
      },
    ],
    skins: [
      {
        id: "default",
        name: "Default",
        slots: [
          {
            slot: "body",
            attachments: [
              {
                id: "body_mesh",
                name: "Body",
                pivot: { offset: { x: 0.0, y: 0.0 }, rotation_rad: 0.0 },
                kind: {
                  kind: "mesh",
                  asset: "hero_body",
                  region: null,
                  vertices: VERTICES,
                  uvs: UVS,
                  triangles: TRIANGLES,
                  bone_influences: [
                    { bone: "root", weights: [1.0, 1.0, 0.5, 0.5] },
                    { bone: "arm", weights: [0.0, 0.0, 0.5, 0.5] },
                  ],
                  bone_weight_locks: [
                    { bone: "root", vertices: [0, 1] },
                    { bone: "arm", vertices: [2, 3] },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
    default_skin: "default",
    layers: [
      { id: "base", name: "Base", visible: true, locked: false, mask: null },
    ],
    clips: [
      {
        id: "wave",
        name: "Wave",
        duration_s: 2.0,
        looping: true,
        mask: null,
        mesh_deform_tracks: [
          {
            attachment: "body_mesh",
            geometry: { vertices: VERTICES, triangles: TRIANGLES },
            keys: [
              {
                time_s: 0.0,
                offsets: [{ vertex: 0, offset: { x: 0.0, y: 0.0 } }],
                interpolation: { mode: "linear" },
              },
              {
                time_s: 1.0,
                offsets: [
                  { vertex: 0, offset: { x: 0.5, y: -0.5 } },
                  { vertex: 3, offset: { x: 0.25, y: 0.25 } },
                ],
                interpolation: { mode: "linear" },
              },
            ],
          },
        ],
        events: [],
      },
    ],
  });

/// Same document with the deformation track's geometry record edited so it no
/// longer matches the addressed mesh attachment.
const staleGeometryJson = (mutate) => {
  const doc = parse(documentJson());
  mutate(doc.clips[0].mesh_deform_tracks[0].geometry);
  return JSON.stringify(doc);
};

const meshKind = (doc) =>
  doc.skins[0].slots[0].attachments[0].kind;

const api = new Animator();
const loaded = parse(api.load_json(documentJson()));
assert(loaded.ok === true && loaded.revision === 0, "load_json failed");

const canonical = api.export_json();
const canonicalExport = parse(canonical);
assert(canonicalExport.ok === true, "export_json failed");
const exported = parse(canonicalExport.document);
const clip = exported.clips[0];
const track = clip.mesh_deform_tracks[0];
const kind = meshKind(exported);
assert(track.attachment === "body_mesh", "track must keep its attachment id");
assert(
  JSON.stringify(track.geometry.vertices) === JSON.stringify(VERTICES) &&
    JSON.stringify(track.geometry.triangles) === JSON.stringify(TRIANGLES),
  "track geometry binding must round-trip exactly",
);
assert(track.keys.length === 2, "both keys must survive the round trip");
assert(
  track.keys[0].offsets.length === 1 && track.keys[1].offsets.length === 2,
  "sparse offsets must stay sparse, not expand to one entry per vertex",
);
assert(
  track.keys[1].offsets[1].vertex === 3 &&
    track.keys[1].offsets[1].offset.x === 0.25 &&
    track.keys[1].offsets[1].offset.y === 0.25,
  "sparse offsets must keep vertex index and value",
);
assert(
  JSON.stringify(kind.bone_influences) ===
    JSON.stringify([
      { bone: "root", weights: [1.0, 1.0, 0.5, 0.5] },
      { bone: "arm", weights: [0.0, 0.0, 0.5, 0.5] },
    ]),
  "persistent bone influences must round-trip",
);
assert(
  JSON.stringify(kind.bone_weight_locks) ===
    JSON.stringify([
      { bone: "root", vertices: [0, 1] },
      { bone: "arm", vertices: [2, 3] },
    ]),
  "persistent weight locks must round-trip",
);
console.log(
  "PASS load/export keeps a sparse deform track and mesh weight locks together",
);

const ronApi = new Animator();
const ronExport = parse(api.export_ron());
assert(ronExport.ok === true && ronExport.format === "ron", "export_ron failed");
assert(
  ronExport.document.includes("mesh_deform_tracks"),
  "RON export must carry the deform track",
);
const ronLoaded = parse(ronApi.load_ron(ronExport.document));
assert(ronLoaded.ok === true, `RON reload failed: ${ronExport.document}`);
assert(
  ronApi.export_json() === canonical,
  "JSON -> RON -> JSON must be byte-identical",
);
console.log("PASS deform track and locks survive the RON round trip");

// A document that never mentioned deformation keeps the older wire shape.
const plain = parse(documentJson());
delete plain.clips[0].mesh_deform_tracks;
delete meshKind(plain).bone_weight_locks;
const plainApi = new Animator();
assert(
  parse(plainApi.load_json(JSON.stringify(plain))).ok === true,
  "plain document failed to load",
);
const plainJson = parse(plainApi.export_json()).document;
assert(
  !plainJson.includes("mesh_deform_tracks") && !plainJson.includes("bone_weight_locks"),
  "unused fields must stay absent from the wire",
);
console.log("PASS meshes and clips without the new fields keep the old shape");

/// Loading must fail, leave the handle unloaded, and name the geometry record
/// when a track was authored against different geometry than the mesh holds.
const assertRejected = (mutate, expectedPath) => {
  const api = new Animator();
  const result = parse(api.load_json(staleGeometryJson(mutate)));
  assert(result.ok === false, `${expectedPath} must be rejected`);
  assert(result.error.code === "invalid_document", `code ${result.error.code}`);
  assert(
    result.error.message.includes(expectedPath),
    `message must name ${expectedPath}, got ${result.error.message}`,
  );
  assert(api.is_loaded() === false, "a rejected load must not bind a store");
};

assertRejected((geometry) => {
  geometry.vertices[2].x = 1.5;
}, "mesh_deform_tracks[0].geometry.vertices");

assertRejected((geometry) => {
  geometry.triangles = [
    [0, 2, 1],
    [0, 2, 3],
  ];
}, "mesh_deform_tracks[0].geometry.triangles");

assertRejected((geometry) => {
  geometry.vertices = VERTICES.slice(0, 3);
  geometry.triangles = [[0, 1, 2]];
}, "mesh_deform_tracks[0].geometry.vertices");

console.log("PASS stale geometry is rejected for changed vertices and triangles");
