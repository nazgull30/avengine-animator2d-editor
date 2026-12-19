// Numeric measurement helpers for the mesh defect fixture.
//
// The committed WebAssembly package already evaluates the skeleton: one
// `animator_sample` call returns the sampled world affine of every node and the
// world affine of every attachment. This module composes those with the
// document's rest vertices, triangles and weights using the bind math the
// schema documents for `AttachmentKind::Mesh`, so a check can measure posed
// vertex positions without a browser, a renderer or a second skinning
// implementation in the runtime.
//
// The fixture keeps every node's `local` equal to its `rest` transform, so a
// clip-less sample is exactly the bind pose. [`bindPose`] asserts that invariant
// once per fixture, and every later helper takes the bind pose as the skin
// reference.

/** Stable ids the fixture pins. A rename must fail a check, not slip through. */
export const MESH_DEFECT_IDS = Object.freeze({
  nodes: ["root", "bend", "twist", "split", "gap_bone", "detach_bone", "hand", "anchor"],
  slots: ["body", "hard", "tip", "sleeve", "gap", "seal", "detach", "fold"],
  attachments: [
    "body_mesh",
    "hard_mesh",
    "tip_mesh",
    "sleeve_mesh",
    "gap_mesh",
    "seal_mesh",
    "detach_mesh",
    "fold_quad",
  ],
  clips: [
    "rest_control",
    "bend_moderate",
    "twist_roll",
    "extreme_pose",
    "gap_open",
    "detach_open",
    "clip_overlap",
    "unstable_weights",
    "fold_inverted",
  ],
  skin: "default",
});

/** One 2D affine, `[[m11 m12 tx] [m21 m22 ty] [0 0 1]]`, as the runtime emits it. */
export const IDENTITY = Object.freeze({ m11: 1, m12: 0, m21: 0, m22: 1, tx: 0, ty: 0 });

export function mul(a, b) {
  return {
    m11: a.m11 * b.m11 + a.m12 * b.m21,
    m12: a.m11 * b.m12 + a.m12 * b.m22,
    m21: a.m21 * b.m11 + a.m22 * b.m21,
    m22: a.m21 * b.m12 + a.m22 * b.m22,
    tx: a.m11 * b.tx + a.m12 * b.ty + a.tx,
    ty: a.m21 * b.tx + a.m22 * b.ty + a.ty,
  };
}

export function determinant(a) {
  return a.m11 * a.m22 - a.m12 * a.m21;
}

/** Inverse of a finite, non-singular affine; mirrors `Affine2::inverse`. */
export function inverse(a) {
  const det = determinant(a);
  if (!Number.isFinite(det) || det === 0) return null;
  return {
    m11: a.m22 / det,
    m12: -a.m12 / det,
    m21: -a.m21 / det,
    m22: a.m11 / det,
    tx: (a.m12 * a.ty - a.m22 * a.tx) / det,
    ty: (a.m21 * a.tx - a.m11 * a.ty) / det,
  };
}

export function apply(a, point) {
  return {
    x: a.m11 * point.x + a.m12 * point.y + a.tx,
    y: a.m21 * point.x + a.m22 * point.y + a.ty,
  };
}

export function distance(p, q) {
  return Math.hypot(p.x - q.x, p.y - q.y);
}

/** Twice the signed area; positive for a counter-clockwise triangle. */
export function signedArea2([a, b, c]) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

export function signedArea(triangle) {
  return signedArea2(triangle) / 2;
}

/**
 * Read one posed snapshot of the fixture: node worlds, attachment worlds and
 * the document meshes the sample resolved.
 *
 * `call` is the `tools.call` of `createStandalone()`. `sample` is the raw
 * `animator_sample` envelope body, so callers can assert on it too.
 */
export async function pose(call, { clip, time_s = 0 }) {
  const reply = await call("animator_sample", {
    clip: clip ?? null,
    skin: MESH_DEFECT_IDS.skin,
    time_s,
  });
  const body = JSON.parse(reply.content[0].text);
  if (body.ok !== true) {
    throw new Error(`animator_sample failed: ${JSON.stringify(body.error ?? body)}`);
  }
  const worlds = new Map(body.sample.nodes.map((node) => [node.id, node.world]));
  const attachmentWorlds = new Map(
    body.sample.drawables.map((drawable) => [drawable.attachment_id, drawable.attachment_world]),
  );
  return { body, worlds, attachmentWorlds };
}

/** The document meshes, keyed by attachment id. */
export async function meshes(call) {
  const reply = await call("animator_inspect", { mode: "snapshot" });
  const body = JSON.parse(reply.content[0].text);
  if (body.ok !== true) {
    throw new Error(`animator_inspect failed: ${JSON.stringify(body.error ?? body)}`);
  }
  const found = new Map();
  for (const group of body.document.skins[0].slots) {
    for (const attachment of group.attachments) {
      if (attachment.kind.kind !== "mesh") continue;
      found.set(attachment.id, { id: attachment.id, slot: group.slot, ...attachment.kind });
    }
  }
  return { body, meshes: found };
}

/**
 * Bind pose of one opened fixture, with the fixture invariant checked: every
 * node's sampled `local` must equal its `rest` transform, otherwise a clip-less
 * sample is not the bind pose and every measurement here is meaningless.
 */
export async function bindPose(call, document) {
  const rest = await pose(call, { clip: null });
  for (const node of document.document.skeleton.nodes) {
    const sampled = rest.body.sample.nodes.find((entry) => entry.id === node.id);
    if (sampled === undefined) throw new Error(`node ${node.id} was not sampled`);
    assertSameTransform(`node ${node.id}`, sampled.local, node.rest);
  }
  return rest;
}

/// The fixture's whole measurement model rests on `local == rest`, so check it.
function assertSameTransform(label, local, rest) {
  const close = (a, b) => Math.abs(a - b) <= 1e-12;
  const pairs = [
    ["translation.x", local.translation.x, rest.translation.x],
    ["translation.y", local.translation.y, rest.translation.y],
    ["rotation_rad", local.rotation_rad, rest.rotation_rad],
    ["scale.x", local.scale.x, rest.scale.x],
    ["scale.y", local.scale.y, rest.scale.y],
    ["shear.x", local.shear?.x ?? 0, rest.shear?.x ?? 0],
    ["shear.y", local.shear?.y ?? 0, rest.shear?.y ?? 0],
  ];
  for (const [name, actual, expected] of pairs) {
    if (!close(actual, expected)) {
      throw new Error(`${label} local ${name} is ${actual}, not its rest ${expected}`);
    }
  }
}

/**
 * Document-space vertex positions of one mesh at one pose.
 *
 * The schema contract is `p = A_rest * v` for the rest point and
 * `skin(v) = sum_b w_b * (W_pose(b) * inverse(W_rest(b))) * p` for a weighted
 * mesh, with `A_pose * v` for the unweighted rigid fallback.
 */
export function skinned(mesh, posed, bind) {
  const restWorld = bind.attachmentWorlds.get(mesh.id);
  if (restWorld === undefined) throw new Error(`no bind world for ${mesh.id}`);
  const posedWorld = posed.attachmentWorlds.get(mesh.id) ?? restWorld;
  const restPoints = mesh.vertices.map((vertex) => apply(restWorld, vertex));
  const rows = mesh.bone_influences ?? [];
  if (rows.length === 0) {
    return mesh.vertices.map((vertex) => apply(posedWorld, vertex));
  }
  const skinMatrices = rows.map((row) => {
    const posedWorldOfBone = posed.worlds.get(row.bone);
    const bindWorldOfBone = bind.worlds.get(row.bone);
    if (posedWorldOfBone === undefined || bindWorldOfBone === undefined) {
      throw new Error(`mesh ${mesh.id} names unknown bone ${row.bone}`);
    }
    const back = inverse(bindWorldOfBone);
    if (back === null) throw new Error(`bone ${row.bone} has a singular bind world`);
    return mul(posedWorldOfBone, back);
  });
  return restPoints.map((point, index) => {
    let x = 0;
    let y = 0;
    for (const [row, matrix] of skinMatrices.entries()) {
      const weight = rows[row].weights[index];
      if (weight === 0) continue;
      const moved = apply(matrix, point);
      x += weight * moved.x;
      y += weight * moved.y;
    }
    return { x, y };
  });
}

export function triangles(mesh, points) {
  return mesh.triangles.map((triangle) =>
    triangle.map((index) => {
      const point = points[index];
      if (point === undefined) throw new Error(`triangle index ${index} out of range`);
      return point;
    }),
  );
}

/** Unique undirected mesh edges as `[a, b]` vertex index pairs. */
export function edges(mesh) {
  const seen = new Map();
  for (const triangle of mesh.triangles) {
    for (const [a, b] of [
      [triangle[0], triangle[1]],
      [triangle[1], triangle[2]],
      [triangle[2], triangle[0]],
    ]) {
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      seen.set(key, a < b ? [a, b] : [b, a]);
    }
  }
  return [...seen.values()];
}

/** Largest `|posed edge| / |rest edge|` over the mesh, and the edge that owns it. */
export function maxEdgeStretch(mesh, restPoints, posedPoints) {
  let worst = { ratio: 0, edge: null };
  for (const [a, b] of edges(mesh)) {
    const rest = distance(restPoints[a], restPoints[b]);
    if (rest === 0) continue;
    const ratio = distance(posedPoints[a], posedPoints[b]) / rest;
    if (ratio > worst.ratio) worst = { ratio, edge: [a, b] };
  }
  return worst;
}

/** Largest summed per-bone weight change across one mesh edge. */
export function maxWeightGradient(mesh) {
  const rows = mesh.bone_influences ?? [];
  let worst = { delta: 0, edge: null };
  if (rows.length === 0) return worst;
  for (const [a, b] of edges(mesh)) {
    let delta = 0;
    for (const row of rows) delta += Math.abs(row.weights[a] - row.weights[b]);
    if (delta > worst.delta) worst = { delta, edge: [a, b] };
  }
  return worst;
}

/** Connected components of the triangle graph, each sorted ascending. */
export function islands(mesh) {
  const parent = mesh.vertices.map((_, index) => index);
  const find = (index) => {
    let cursor = index;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    return cursor;
  };
  const union = (a, b) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB);
  };
  for (const [a, b, c] of mesh.triangles) {
    union(a, b);
    union(b, c);
  }
  const groups = new Map();
  for (const index of mesh.vertices.keys()) {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(index);
  }
  return [...groups.values()].sort((left, right) => left[0] - right[0]);
}

/** Vertex index pairs that sit on each other at rest but in different islands. */
export function seamPairs(mesh, restPoints) {
  const groups = islands(mesh);
  const pairs = [];
  for (let left = 0; left < groups.length; left += 1) {
    for (let right = left + 1; right < groups.length; right += 1) {
      for (const a of groups[left]) {
        for (const b of groups[right]) {
          if (distance(restPoints[a], restPoints[b]) < 1e-12) pairs.push([a, b]);
        }
      }
    }
  }
  return pairs;
}

/** Largest posed distance across a seam pair; `0` for a sealed seam. */
export function maxSeamGap(pairs, points) {
  let worst = 0;
  for (const [a, b] of pairs) worst = Math.max(worst, distance(points[a], points[b]));
  return worst;
}

export function centroid(points, indices) {
  let x = 0;
  let y = 0;
  for (const index of indices) {
    x += points[index].x;
    y += points[index].y;
  }
  return { x: x / indices.length, y: y / indices.length };
}

/** Distance between the centroids of two island index groups at one pose. */
export function islandSeparation(points, left, right) {
  return distance(centroid(points, left), centroid(points, right));
}

/** Every vertex weight of a mesh summed per vertex, in vertex order. */
export function weightSums(mesh) {
  return mesh.vertices.map((_, index) => {
    let total = 0;
    for (const row of mesh.bone_influences ?? []) total += row.weights[index];
    return total;
  });
}
