// Shared helpers for the native/browser frame parity checks.
//
// `frame_parity.mjs` samples the fixture through the committed package in Node
// and `frame_parity_browser.mjs` samples it through the same package in real
// Chromium. Both build the canonical frame below, so they compare the identical
// shape with the identical tolerance against `frame_parity_native.json`.

/** Absolute tolerance for every sampled number, in rig units or radians.
 *
 * Both targets run the same `f64` runtime, so the only expected divergence is
 * the platform libm behind `sin`, `cos` and `atan2`, whose results may differ
 * by a few ulps on large-world rigs. A nanometre-scale bound stays far below
 * the smallest authored distance while still allowing that last-bit noise. */
export const TOLERANCE = 1e-9;

export function vec2(value) {
  return { x: value.x, y: value.y };
}

/** One canonical frame: sampled node locals and worlds plus every resolved
 * mesh drawable, independent of which target produced the envelopes. */
export function frameOf(request, sample, meshes) {
  return {
    id: request.id,
    document: request.document,
    clip: request.clip ?? null,
    pose: request.pose ?? null,
    skin: request.skin,
    time_s: request.time_s,
    nodes: sample.nodes.map((node) => ({
      id: node.id,
      parent: node.parent,
      local: {
        translation: vec2(node.local.translation),
        rotation_rad: node.local.rotation_rad,
        scale: vec2(node.local.scale),
      },
      world: {
        m11: node.world.m11,
        m12: node.world.m12,
        m21: node.world.m21,
        m22: node.world.m22,
        tx: node.world.tx,
        ty: node.world.ty,
      },
    })),
    meshes: meshes.map((mesh) => ({
      slot: mesh.slot,
      attachment: mesh.attachment,
      source_attachment: mesh.source_attachment,
      layer: mesh.layer,
      draw_order: mesh.draw_order,
      asset: mesh.asset,
      region: mesh.region,
      positions: mesh.positions.map(vec2),
      uvs: mesh.uvs.map(vec2),
      indices: mesh.indices,
    })),
  };
}

/** Compare one expected frame with one actual frame.
 *
 * Numeric differences at or below TOLERANCE pass; larger ones and any
 * structural difference are reported in `mismatches`. The largest numeric
 * difference seen, wherever it sits, is returned in `worst` for diagnostics. */
export function compareFrames(expected, actual) {
  const worst = { value: 0, path: "$" };
  const mismatches = [];
  walk(expected, actual, "frame", worst, mismatches);
  return { worst, mismatches };
}

function walk(expected, actual, path, worst, mismatches) {
  if (typeof expected === "number" && typeof actual === "number") {
    const difference = Math.abs(expected - actual);
    if (difference > worst.value) {
      worst.value = difference;
      worst.path = path;
    }
    if (difference > TOLERANCE) {
      mismatches.push(`${path}: ${expected} vs ${actual} differs by ${difference} > ${TOLERANCE}`);
    }
    return;
  }
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) {
      mismatches.push(`${path}: array shape differs`);
      return;
    }
    if (expected.length !== actual.length) {
      mismatches.push(`${path}: array length ${expected.length} vs ${actual.length}`);
      return;
    }
    expected.forEach((entry, index) => walk(entry, actual[index], `${path}[${index}]`, worst, mismatches));
    return;
  }
  if (expected && actual && typeof expected === "object" && typeof actual === "object") {
    const expectedKeys = Object.keys(expected).sort();
    const actualKeys = Object.keys(actual).sort();
    if (JSON.stringify(expectedKeys) !== JSON.stringify(actualKeys)) {
      mismatches.push(`${path}: keys ${expectedKeys} vs ${actualKeys}`);
      return;
    }
    for (const key of expectedKeys) walk(expected[key], actual[key], `${path}.${key}`, worst, mismatches);
    return;
  }
  if (expected !== actual) mismatches.push(`${path}: ${JSON.stringify(expected)} vs ${JSON.stringify(actual)}`);
}
