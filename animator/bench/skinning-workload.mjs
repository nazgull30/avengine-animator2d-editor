//! Deterministic matched skinning workload and its CPU reference.
//!
//! The mesh benchmark can only reach the Rust sampler through `sample_json`, which
//! always includes pose evaluation and envelope serialization, so it cannot price
//! skinning alone and cannot be compared against GPU work vertex by vertex. This
//! module builds the same small problem the sampler solves for a mesh vertex —
//! two weighted bones and an affine transform — and a CPU reference that mirrors
//! the GLSL shader in `skinning-match.mjs` exactly: the same vertices, the same
//! weights and the same two affine matrices. It is benchmark-only code and is not
//! used by the editor.
//!
//! Conventions match the schema and the runtime: rig units, Y up, and a world
//! matrix whose columns are `[a, b]`, `[c, d]` with translation `[tx, ty]`, so
//! `x' = a * x + c * y + tx` and `y' = b * x + d * y + ty`.

/// Small deterministic PRNG shared with the project generator's style.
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

/// Two affine bones with a rotation, a non-uniform scale and a translation each.
function boneMatrices() {
  const rotation = (angle) => ({ a: Math.cos(angle), b: Math.sin(angle), c: -Math.sin(angle), d: Math.cos(angle) });
  const first = rotation(0.31);
  const second = rotation(-0.47);
  return [
    { a: first.a * 1.0, b: first.b * 1.0, c: first.c * 1.0, d: first.d * 1.0, tx: 12.5, ty: -7.25 },
    { a: second.a * 1.02, b: second.b * 1.02, c: second.c * 1.02, d: second.d * 1.02, tx: -9.75, ty: 4.5 },
  ];
}

/// Vertices on a jittered grid, one blend weight per vertex, two bone matrices.
///
/// The vertex count is the load dimension the mesh sweep varies, so the same
/// values can be compared across CPU and GPU.
export function buildSkinningWorkload({ vertices = 9216, seed = 0x5eed } = {}) {
  const random = mulberry32(seed);
  const positions = new Float32Array(vertices * 2);
  const weights = new Float32Array(vertices);
  const side = Math.ceil(Math.sqrt(vertices));
  for (let index = 0; index < vertices; index += 1) {
    const column = index % side;
    const row = Math.floor(index / side);
    positions[index * 2] = ((column / Math.max(1, side - 1)) * 80 - 40) + random() * 0.01;
    positions[index * 2 + 1] = ((row / Math.max(1, side - 1)) * 80 - 40) + random() * 0.01;
    // Weights span the full blend range, with a bias towards the lower bone like
    // a grid mesh whose rows sit near one of them.
    weights[index] = Math.min(1, Math.max(0, row / Math.max(1, side - 1) + (random() - 0.5) * 0.05));
  }
  return { vertices, positions, weights, bones: boneMatrices() };
}

/// CPU reference: `mix(bone0 * p, bone1 * p, w)` with a 2x3 affine per bone.
///
/// Writes float32 results so the comparison against the WebGL2 transform
/// feedback buffer is a precision difference, not a typing difference.
export function skinCpu(workload, out = new Float32Array(workload.vertices * 2)) {
  const { positions, weights, bones } = workload;
  const [first, second] = bones;
  for (let index = 0; index < workload.vertices; index += 1) {
    const x = positions[index * 2];
    const y = positions[index * 2 + 1];
    const weight = weights[index];
    const firstX = first.a * x + first.c * y + first.tx;
    const firstY = first.b * x + first.d * y + first.ty;
    const secondX = second.a * x + second.c * y + second.tx;
    const secondY = second.b * x + second.d * y + second.ty;
    out[index * 2] = firstX + (secondX - firstX) * weight;
    out[index * 2 + 1] = firstY + (secondY - firstY) * weight;
  }
  return out;
}

/// Largest absolute component difference between two position arrays.
export function maxDifference(left, right) {
  let max = 0;
  for (let index = 0; index < left.length; index += 1) max = Math.max(max, Math.abs(left[index] - right[index]));
  return max;
}
