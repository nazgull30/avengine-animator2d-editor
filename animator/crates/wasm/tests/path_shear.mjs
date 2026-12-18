// Probe the shipped WebAssembly package on a `bone_path` chain whose first
// joint carries nonzero keyed shear. The expectations mirror the Rust
// regression in `animator/crates/runtime/tests/shear.rs`: the tangent solver
// keeps the sampled shear, compensates the tangent rotation for the slanted
// local x axis, and still seats every joint on its arc-length sample, while the
// chain-scale solver spans the same samples with the shear in the scale offset.
// Usage:
//   node path_shear.mjs <pkg-dir>
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [, , pkgDir] = process.argv;
if (!pkgDir) {
  throw Error("usage: node path_shear.mjs <pkg-dir>");
}

const moduleUrl = pathToFileURL(join(pkgDir, "avengine_animator_wasm.js")).href;
const wasmBytes = await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
const { default: init, Animator } = await import(moduleUrl);
await init({ module_or_path: wasmBytes });

const parse = (text) => JSON.parse(text);
const EPSILON = 1e-9;
function approx(actual, expected, context) {
  if (Math.abs(actual - expected) > EPSILON) {
    throw Error(`${context}: expected ${expected} but got ${actual}`);
  }
}

const linear = { mode: "linear" };
const eased = {
  mode: "cubic_bezier",
  control1: { x: 0.25, y: 0.0 },
  control2: { x: 0.75, y: 1.0 },
};
const stepped = { mode: "stepped" };

/// Same key timing and values as the Rust `body_shear_keys` helper, so the
/// sampled point at 0.6 s is the symmetric cubic midpoint `(0.3, 0.1)`.
function shearKeys() {
  return [
    { time_s: 0.0, value: { x: 0.0, y: 0.0 }, interpolation: linear },
    { time_s: 0.4, value: { x: 0.8, y: -0.4 }, interpolation: eased },
    { time_s: 0.8, value: { x: -0.2, y: 0.6 }, interpolation: stepped },
    { time_s: 1.0, value: { x: 0.5, y: 0.5 }, interpolation: linear },
  ];
}

function transform(tx, ty, rotationDeg, scaleX, scaleY, shearX, shearY) {
  return {
    translation: { x: tx, y: ty },
    rotation_rad: (rotationDeg * Math.PI) / 180,
    scale: { x: scaleX, y: scaleY },
    shear: { x: shearX, y: shearY },
  };
}

function pathConstraint(mode, blend) {
  const chain = ["body", "arm"];
  const kind = {
    kind: "bone_path",
    chain,
    path: {
      start: { x: 0.0, y: 0.0 },
      segments: [{ kind: "line", to: { x: 4.0, y: 0.0 } }],
      closed: false,
    },
    spacing: 1.0,
    start: 0.5,
    mode,
  };
  return {
    id: "chain_on_path",
    name: "Chain On Path",
    enabled: true,
    blend,
    kind,
  };
}

/// Straight horizontal chain with a slanted body joint: the authored local
/// shear is `(0.15, -0.05)` and the `idle` clip keys it as in the Rust test.
function document(mirror, mode, blend) {
  const body = transform(0.0, 1.5, 0, 1.0, 1.0, mirror ? 0.3 : 0.15, mirror ? 0.1 : -0.05);
  const arm = transform(0.75, 0.25, 0, 1.0, 1.0, 0.0, 0.0);
  if (mirror) body.scale = { x: -1.0, y: 1.0 };
  return {
    schema_version: 2,
    name: "path_shear_probe",
    units: { pixels_per_unit: 1.0 },
    skeleton: {
      nodes: [
        { id: "root", name: "Root", parent: null, rest: transform(0, 0, 0, 1, 1, 0, 0), local: transform(0, 0, 0, 1, 1, 0, 0) },
        { id: "body", name: "Body", parent: "root", rest: body, local: body, length: 1.5 },
        { id: "arm", name: "Arm", parent: "body", rest: arm, local: arm, length: 1.2 },
      ],
    },
    slots: [
      {
        id: "body_slot",
        name: "Body Slot",
        bone: "body",
        layer: "base",
        default_attachment: null,
        draw_order: 0,
      },
    ],
    skins: [{ id: "default", name: "Default", slots: [] }],
    default_skin: "default",
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
    constraints: [pathConstraint(mode, blend)],
    clips: [
      {
        id: "idle",
        name: "Idle",
        duration_s: 1.0,
        looping: true,
        mask: null,
        transform_tracks: [
          {
            node: "body",
            translation: [],
            rotation: [],
            scale: [],
            ...(mirror ? {} : { shear: shearKeys() }),
          },
        ],
      },
    ],
  };
}

function sampleAt(api, timeS) {
  const response = parse(
    api.sample_json(
      JSON.stringify({ clip: "idle", pose: null, skin: "default", time_s: timeS }),
    ),
  );
  if (response.ok !== true) {
    throw Error(`sample failed: ${JSON.stringify(response.error)}`);
  }
  return response.sample;
}

function node(sample, id) {
  const found = sample.nodes.find((entry) => entry.id === id);
  if (!found) throw Error(`node ${id} missing from the sample`);
  return found;
}

function load(payload) {
  const api = new Animator();
  const result = parse(api.load_json(JSON.stringify(payload)));
  if (result.ok !== true) {
    throw Error(`document rejected: ${JSON.stringify(result.error)}`);
  }
  return api;
}

/// Tangent placement: the joint keeps its keyed shear, sits on its sample, and
/// the tangent compensation still leaves the world x axis along `+X`.
const tangent = load(document(false, "tangent", 1.0));
const tangentSample = sampleAt(tangent, 0.6);
const tangentBody = node(tangentSample, "body");
approx(tangentBody.local.shear.x, 0.3, "tangent body shear x");
approx(tangentBody.local.shear.y, 0.1, "tangent body shear y");
approx(tangentBody.world.tx, 0.5, "tangent body x");
approx(tangentBody.world.ty, 0.0, "tangent body y");
approx(
  Math.atan2(tangentBody.world.m21, tangentBody.world.m11),
  0.0,
  "tangent body x axis follows +X",
);
const tangentArm = node(tangentSample, "arm");
approx(tangentArm.world.tx, 1.5, "tangent arm x");
approx(tangentArm.world.ty, 0.0, "tangent arm y");
console.log("PASS tangent placement keeps keyed shear and seats the chain");

/// A half blend keeps the sampled shear, because shear survives the mix.
const blended = node(sampleAt(load(document(false, "tangent", 0.5)), 0.6), "body");
approx(blended.local.shear.x, 0.3, "half blend shear x");
approx(blended.local.shear.y, 0.1, "half blend shear y");
console.log("PASS half blend keeps the sampled shear");

/// Chain-scale placement: shear stays in the local transform and the chain's
/// tips still land on the next sample.
const spanning = sampleAt(load(document(false, "chain_scale", 1.0)), 0.6);
const spanningBody = node(spanning, "body");
approx(spanningBody.local.shear.x, 0.3, "chain-scale body shear x");
approx(spanningBody.local.shear.y, 0.1, "chain-scale body shear y");
approx(spanningBody.world.tx, 0.5, "chain-scale body x");
approx(spanningBody.world.ty, 0.0, "chain-scale body y");
const spanningArm = node(spanning, "arm");
approx(spanningArm.world.tx, 1.5, "chain-scale arm x");
approx(spanningArm.world.ty, 0.0, "chain-scale arm y");
console.log("PASS chain-scale placement spans the next sample with shear");

/// Mirrored scale: the sign survives and the chain still reaches the sample.
const mirrored = sampleAt(load(document(true, "chain_scale", 1.0)), 0.0);
const mirroredBody = node(mirrored, "body");
approx(mirroredBody.local.shear.x, 0.3, "mirrored body shear x");
approx(mirroredBody.local.shear.y, 0.1, "mirrored body shear y");
if (!(mirroredBody.local.scale.x < 0)) {
  throw Error("mirrored body must keep its negative x scale");
}
const mirroredArm = node(mirrored, "arm");
approx(mirroredArm.world.tx, 1.5, "mirrored arm x");
approx(mirroredArm.world.ty, 0.0, "mirrored arm y");
console.log("PASS mirrored chain-scale keeps the sign and the next sample");
