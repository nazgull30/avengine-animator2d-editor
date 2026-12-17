//! Deterministic large-project generator for the project benchmark.
//!
//! The benchmark needs representative size, not realistic artwork, so this
//! builds a project out of the committed Orbit demo and scales it along the
//! axes that cost the document store the most: skeleton nodes, clips, and mesh
//! deformation tracks. Every mesh deformation track stores its own
//! `MeshGeometryBinding`, so repeating the same attachment across clips is
//! exactly the duplication the benchmark measures. Everything is seeded and
//! bounded so two runs on the same machine produce the same document.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, "../..");
const orbitJsonPath = join(repoRoot, "animator/editor/demo/orbit.json");

/// Small deterministic PRNG so geometry is stable across runs and machines.
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/// Default workload: a mid-sized rig with many clips.
///
/// Bounded deliberately: 32 clips of 12 mesh tracks with 96-vertex grids is
/// already about 0.36 MB of pure geometry duplication, and 64 history states of
/// that document are what makes the memory cost visible without turning the
/// benchmark into a stress test.
export const DEFAULT_WORKLOAD = Object.freeze({
  clips: 32,
  extraNodes: 48,
  meshes: 12,
  meshColumns: 12,
  meshRows: 8,
  keysPerMeshTrack: 4,
  transformKeys: 8,
  durationS: 2,
});

/// A grid mesh with two triangles per cell and one bone influence per row.
function gridMesh(index, columns, rows) {
  const random = mulberry32(0x5eed + index);
  const vertices = [];
  const uvs = [];
  const triangles = [];
  const boneInfluences = [
    { bone: "root", weights: [] },
    { bone: "pelvis", weights: [] },
  ];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = (column / (columns - 1)) * 40 - 20;
      const y = (row / (rows - 1)) * 80 - 40;
      vertices.push({ x: Number((x + random() * 0.01).toFixed(4)), y: Number((y + random() * 0.01).toFixed(4)) });
      uvs.push({ x: column / (columns - 1), y: row / (rows - 1) });
      const weight = Number((row / (rows - 1)).toFixed(4));
      boneInfluences[0].weights.push(Number((1 - weight).toFixed(4)));
      boneInfluences[1].weights.push(weight);
    }
  }
  for (let row = 0; row < rows - 1; row += 1) {
    for (let column = 0; column < columns - 1; column += 1) {
      const a = row * columns + column;
      const b = a + 1;
      const c = a + columns;
      const d = c + 1;
      triangles.push([a, b, d], [a, d, c]);
    }
  }
  return { vertices, uvs, triangles, boneInfluences };
}

/// Mesh deformation keys that touch a few sparse vertices per key.
function meshKeys(times, vertexCount) {
  return times.map((timeS, keyIndex) => {
    const offsets = [];
    const touched = Math.min(3, vertexCount);
    for (let step = 0; step < touched; step += 1) {
      const vertex = (keyIndex * 7 + step * 3) % vertexCount;
      offsets.push({
        vertex,
        offset: {
          x: Number((Math.sin(timeS + step) * 0.5).toFixed(4)),
          y: Number((Math.cos(timeS + step) * 0.5).toFixed(4)),
        },
      });
    }
    // Offsets must be strictly increasing by vertex index.
    offsets.sort((left, right) => left.vertex - right.vertex);
    const deduped = offsets.filter((entry, index) => index === 0 || entry.vertex !== offsets[index - 1].vertex);
    return { time_s: timeS, offsets: deduped, interpolation: { mode: "linear" } };
  });
}

/// Rotation keys spread evenly over one clip.
function transformKeys(times, phase) {
  return times.map((timeS, index) => ({
    time_s: timeS,
    value: Number((Math.sin(phase + index * 0.4) * 0.2).toFixed(6)),
    interpolation: { mode: "linear" },
  }));
}

/// Serialized size of one geometry binding, in JSON bytes.
export function geometryBytes(geometry) {
  return Buffer.byteLength(
    JSON.stringify({ vertices: geometry.vertices, triangles: geometry.triangles }),
    "utf8",
  );
}

/// Build one large document plus a summary of its duplicated geometry.
///
/// `orbitJson` is read once from the committed demo so the base rig stays a
/// real, validated document rather than a hand-written minimum.
export function buildLargeProject(overrides = {}) {
  const workload = { ...DEFAULT_WORKLOAD, ...overrides };
  const document = JSON.parse(readFileSync(orbitJsonPath, "utf8"));
  // Mesh deformation needs schema version 2 and the generator writes nothing
  // that a newer version owns.
  document.schema_version = 2;
  document.name = `Large Project ${workload.clips}c/${workload.meshes}m`;

  // --- extra skeleton nodes ------------------------------------------------
  for (let index = 0; index < workload.extraNodes; index += 1) {
    const parent = index === 0 ? "pelvis" : `gen.bone.${index - 1}`;
    const rest = {
      translation: { x: 0, y: index === 0 ? -20 : -8 },
      rotation_rad: 0,
      scale: { x: 1, y: 1 },
    };
    document.skeleton.nodes.push({
      id: `gen.bone.${index}`,
      name: `Gen Bone ${index}`,
      parent,
      rest,
      local: JSON.parse(JSON.stringify(rest)),
      length: null,
    });
  }
  const nodeIds = document.skeleton.nodes.map((node) => node.id);

  // --- mesh attachments ----------------------------------------------------
  const meshes = [];
  for (let index = 0; index < workload.meshes; index += 1) {
    const grid = gridMesh(index, workload.meshColumns, workload.meshRows);
    const restVertices = grid.vertices;
    const id = `gen.mesh.${index}`;
    meshes.push({
      id,
      slot: `gen.slot.${index}`,
      geometry: { vertices: restVertices, triangles: grid.triangles },
      attachment: {
        id,
        name: `Gen Mesh ${index}`,
        pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
        kind: {
          kind: "mesh",
          asset: `gen.asset.${index % 3}`,
          vertices: restVertices,
          uvs: grid.uvs,
          triangles: grid.triangles,
          bone_influences: grid.boneInfluences,
        },
      },
    });
    const slot = {
      id: `gen.slot.${index}`,
      name: `Gen Slot ${index}`,
      bone: index % 2 === 0 ? "pelvis" : `gen.bone.${index % generatedBoneSpan(workload)}`,
      layer: "body",
      default_attachment: id,
      draw_order: 100 + index,
    };
    document.slots.push(slot);
    document.skins[0].slots.push({ slot: slot.id, attachments: [meshes[index].attachment] });
  }

  // --- clips with transform and mesh deformation tracks --------------------
  const times = Array.from({ length: workload.keysPerMeshTrack }, (_, index) =>
    Number(((index / Math.max(1, workload.keysPerMeshTrack - 1)) * workload.durationS).toFixed(4)),
  );
  document.clips = [];
  for (let index = 0; index < workload.clips; index += 1) {
    const transformTimes = Array.from({ length: workload.transformKeys }, (_, step) =>
      Number(((step / Math.max(1, workload.transformKeys - 1)) * workload.durationS).toFixed(4)),
    );
    const clip = {
      id: `gen.clip.${index}`,
      name: `Gen Clip ${index}`,
      duration_s: workload.durationS,
      looping: true,
      mask: null,
      transform_tracks: nodeIds.map((node, nodeIndex) => ({
        node,
        translation: [],
        rotation: transformKeys(transformTimes, nodeIndex * 0.37 + index),
        scale: [],
      })),
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [],
      mesh_deform_tracks: meshes.map((mesh) => ({
        attachment: mesh.id,
        geometry: mesh.geometry,
        keys: meshKeys(times, mesh.geometry.vertices.length),
      })),
    };
    document.clips.push(clip);
  }

  const singleGeometryBytes = meshes.reduce((total, mesh) => total + geometryBytes(mesh.geometry), 0);
  const duplicatedGeometryBytes = singleGeometryBytes * workload.clips;
  const summary = {
    workload,
    nodes: nodeIds.length,
    clips: workload.clips,
    meshTracks: workload.meshes * workload.clips,
    meshVertices: meshes.reduce((total, mesh) => total + mesh.geometry.vertices.length, 0),
    singleGeometryBytes,
    duplicatedGeometryBytes,
    duplicationFactor: workload.clips,
  };
  return { document, content: JSON.stringify(document), summary };
}

/// Keep generated slots pointing at an existing generated bone.
function generatedBoneSpan(workload) {
  return Math.max(1, workload.extraNodes);
}
