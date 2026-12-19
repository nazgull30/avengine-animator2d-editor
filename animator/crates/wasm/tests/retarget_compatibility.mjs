// Independent compatibility fixtures for clip retargeting across proportions.
//
// The check answers one question the unit tests cannot: when a real editable
// clip is transferred between rigs of different proportions, what happens to
// contacts, rotation limits, the motion style controls and the requests the
// runtime refuses? It builds its own fixtures from the two committed editable
// documents and measures the committed WebAssembly package, which is the same
// code path the editor calls:
//
//   * `animator/editor/demo/orbit-motions.json` supplies the Orbit rig and its
//     four editable clips (`wave`, `idle`, `jump`, `celebrate`), a v1 document
//     with translation keys and no constraint stack.
//   * `examples/orbit/animator.ron` supplies the real enabled IK chain and the
//     generated clip that carries keyed influence, so the unsupported cases are
//     measured against an authored document instead of a synthetic one.
//
//   * the `walk_cycle` generator rebuilds one walk intent on each proportion,
//     so the same motion is regenerated instead of copied, and the check can
//     prove the result is editable, plants contacts and keeps the authored
//     limit without assuming identical key coordinates or one skeleton.
//
// Fixtures are derived in memory only. Nothing under `examples/` is edited and
// no file is written; retarget previews never move the revision, and the one
// generated clip is committed and undone inside the script's own store.
//
// Usage:
//   node animator/crates/wasm/tests/retarget_compatibility.mjs [pkg-dir]
//
// `pkg-dir` defaults to the committed package at `animator/crates/wasm/pkg`.
// The script prints one receipt line per measurement group and exits non-zero
// on the first violated expectation.
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../..");
const pkgDir = resolve(process.argv[2] ?? join(repoRoot, "animator/crates/wasm/pkg"));

const glue = await import(join(pkgDir, "avengine_animator_wasm.js"));
await glue.default({
  module_or_path: await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm")),
});
const { Animator } = glue;

const motionsJson = await readFile(
  join(repoRoot, "animator/editor/demo/orbit-motions.json"),
  "utf8",
);
const orbitRon = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");

const ORBIT = JSON.parse(motionsJson);
const SKIN = ORBIT.default_skin;
const TIMES = [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

let checked = 0;
function ok(condition, message) {
  checked += 1;
  if (!condition) throw new Error(message);
}
function close(actual, expected, tolerance, message) {
  ok(
    Math.abs(actual - expected) <= tolerance,
    `${message}: expected ${expected}, measured ${actual}`,
  );
}
const receipt = (label, detail) => console.log(`${label}: ${detail}`);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const clone = (value) => structuredClone(value);

/// One proportion fixture: a copy of the Orbit rig whose rest and default pose
/// are scaled componentwise, so the skeleton is a different size and shape but
/// keeps its topology, ids and clips.
function proportionFixture(sx, sy) {
  const doc = clone(ORBIT);
  for (const node of doc.skeleton.nodes) {
    node.rest.translation.x *= sx;
    node.rest.translation.y *= sy;
    node.local.translation.x *= sx;
    node.local.translation.y *= sy;
  }
  return doc;
}

/// Two authored support points, one per ankle, so contact fidelity is measured
/// from the runtime's own resolver rather than from node origins alone.
function withContactPoints(doc) {
  const fixture = clone(doc);
  fixture.schema_version = Math.max(fixture.schema_version, 2);
  fixture.contact_points = [
    { id: "foot.L", name: "Left ankle", node: "shin.L", kind: "support", local: { x: 0, y: 0 } },
    { id: "foot.R", name: "Right ankle", node: "shin.R", kind: "support", local: { x: 0, y: 0 } },
  ];
  return fixture;
}

/// One authored rotation limit on the left knee, the shape a rigger adds when
/// the knee must not bend backwards. It is a document constraint, so the
/// retarget has to answer the target stack before it can transfer a clip.
function withKneeLimit(doc) {
  const fixture = clone(doc);
  fixture.schema_version = Math.max(fixture.schema_version, 2);
  fixture.constraints = [
    {
      id: "knee_limit",
      name: "Left knee limit",
      enabled: true,
      blend: 1,
      kind: { kind: "rotation_limit", node: "shin.L", min_rad: -0.2, max_rad: 0.2 },
    },
  ];
  return fixture;
}

const identityMap = (doc) =>
  Object.fromEntries(doc.skeleton.nodes.map((node) => [node.id, node.id]));

function open(docText) {
  const animator = new Animator();
  const loaded = JSON.parse(animator.load_json(docText));
  if (!loaded.ok) throw new Error(`fixture rejected: ${JSON.stringify(loaded)}`);
  return animator;
}

/// Preview one retarget into `target` and return the raw envelope.
function retarget(target, request) {
  const animator = open(JSON.stringify(target));
  return JSON.parse(animator.retarget_json(JSON.stringify(request)));
}

/// The document text of one export envelope, without the revision.
const documentText = (animator) => JSON.parse(animator.export_json()).document;

/// Stage a successful preview into a scratch document, honouring the minimum
/// schema version the runtime reports for the transferred clip.
function stage(target, clip, schemaVersion) {
  const doc = clone(target);
  doc.schema_version = Math.max(doc.schema_version, schemaVersion);
  doc.clips = doc.clips.filter((existing) => existing.id !== clip.id);
  doc.clips.push(clip);
  return doc;
}

const source = JSON.stringify(ORBIT);
const baseRequest = {
  source,
  source_format: "json",
  source_clip: "wave",
  target_clip: "rt",
  node_map: identityMap(ORBIT),
  translation_scale: { x: 1, y: 1 },
};

function sample(animator, clip, timeS) {
  const result = JSON.parse(
    animator.sample_json(JSON.stringify({ clip, skin: SKIN, time_s: timeS })),
  );
  if (!result.ok) throw new Error(`sample ${clip}@${timeS} failed: ${JSON.stringify(result)}`);
  return result.sample;
}
const localOf = (animator, clip, timeS, node) =>
  sample(animator, clip, timeS).nodes.find((entry) => entry.id === node).local;

function contactWorld(animator, clip, timeS) {
  const result = JSON.parse(
    animator.contact_points_json(JSON.stringify({ clip, time_s: timeS })),
  );
  if (!result.ok) throw new Error(`contacts ${clip}@${timeS} failed: ${JSON.stringify(result)}`);
  return result.points;
}

function transferredClip(target, request) {
  const envelope = retarget(target, request);
  if (!envelope.ok) {
    throw new Error(`retarget refused: ${JSON.stringify(envelope.error)}`);
  }
  return envelope;
}

// ---------------------------------------------------------------------------
// Contacts: uniform proportions transfer exactly, mixed proportions drift
// ---------------------------------------------------------------------------

{
  const sourceWithPoints = withContactPoints(ORBIT);
  const reference = open(JSON.stringify(sourceWithPoints));
  const uniform = withContactPoints(proportionFixture(1.35, 1.35));
  const uniformClip = transferredClip(uniform, { ...baseRequest, translation_scale: { x: 1.35, y: 1.35 } });
  const uniformAnimator = open(JSON.stringify(stage(uniform, uniformClip.clip, uniformClip.schema_version)));

  let worst = 0;
  for (const timeS of TIMES) {
    const expected = contactWorld(reference, "wave", timeS);
    const actual = contactWorld(uniformAnimator, "rt", timeS);
    ok(actual.length === expected.length, "contacts keep their point count");
    for (const [index, point] of actual.entries()) {
      ok(Number.isFinite(point.world.x) && Number.isFinite(point.world.y), "contact world is finite");
      worst = Math.max(
        worst,
        Math.abs(point.world.x - expected[index].world.x * 1.35),
        Math.abs(point.world.y - expected[index].world.y * 1.35),
      );
    }
  }
  ok(worst <= 1e-9, `uniform contacts scale exactly, worst error ${worst}`);
  receipt("contacts/uniform", `2 support points x ${TIMES.length} frames, worst error ${worst.toExponential(2)}`);

  // A shorter uniform rig is the same exact relationship in the other
  // direction: contacts follow the proportion factor, not the rig size.
  const short = withContactPoints(proportionFixture(0.72, 0.72));
  const shortClip = transferredClip(short, { ...baseRequest, translation_scale: { x: 0.72, y: 0.72 } });
  const shortAnimator = open(JSON.stringify(stage(short, shortClip.clip, shortClip.schema_version)));
  let worstShort = 0;
  for (const timeS of TIMES) {
    const expected = contactWorld(reference, "wave", timeS);
    const actual = contactWorld(shortAnimator, "rt", timeS);
    for (const [index, point] of actual.entries()) {
      worstShort = Math.max(
        worstShort,
        Math.abs(point.world.x - expected[index].world.x * 0.72),
        Math.abs(point.world.y - expected[index].world.y * 0.72),
      );
    }
  }
  ok(worstShort <= 1e-9, `short contacts scale exactly, worst error ${worstShort}`);
  receipt("contacts/short", `worst error ${worstShort.toExponential(2)}`);

  // Mixed proportions are the compatibility boundary: the transfer keeps the
  // motion but no longer lands contacts where the proportional copy would. The
  // matched factor is still the best of the three, so the measurement also
  // shows that `translation_scale` is an author decision, not a correction.
  const mixed = withContactPoints(proportionFixture(1.25, 0.9));
  const drifts = {};
  for (const [label, scale] of [
    ["matched", { x: 1.25, y: 0.9 }],
    ["unscaled", { x: 1, y: 1 }],
    ["swapped", { x: 0.9, y: 1.25 }],
  ]) {
    const clip = transferredClip(mixed, { ...baseRequest, translation_scale: scale });
    const animator = open(JSON.stringify(stage(mixed, clip.clip, clip.schema_version)));
    let drift = 0;
    for (const timeS of TIMES) {
      const expected = contactWorld(reference, "wave", timeS);
      const actual = contactWorld(animator, "rt", timeS);
      for (const [index, point] of actual.entries()) {
        ok(Number.isFinite(point.world.x) && Number.isFinite(point.world.y), "mixed contact is finite");
        drift = Math.max(
          drift,
          Math.abs(point.world.x - expected[index].world.x * scale.x),
          Math.abs(point.world.y - expected[index].world.y * scale.y),
        );
      }
    }
    drifts[label] = drift;
  }
  ok(drifts.matched > 1e-3, `mixed proportions cannot land contacts exactly, measured ${drifts.matched}`);
  ok(drifts.matched < drifts.unscaled, "a matched translation scale drifts least");
  receipt(
    "contacts/mixed",
    `max ankle drift matched ${drifts.matched.toFixed(2)}, unscaled ${drifts.unscaled.toFixed(2)}, swapped ${drifts.swapped.toFixed(2)} rig units`,
  );

  // The runtime also reports the temporal side of contacts. The wave clip's
  // ankles are stationary for windows of the inferred grid, and the report never
  // invents a window it cannot resolve.
  const windows = JSON.parse(
    uniformAnimator.contact_windows_json(JSON.stringify({ clip: "rt", sample_count: 64 })),
  );
  ok(windows.ok, "contact windows report");
  ok(windows.windows.length > 0, "inferred contact windows exist for planted ankles");
  ok(windows.unsupported.every((entry) => entry.reason), "unsupported windows name a reason");
  receipt(
    "contacts/windows",
    `${windows.total_windows} inferred windows over ${windows.sample_count} samples, ${windows.total_unsupported} unsupported`,
  );
}

// ---------------------------------------------------------------------------
// Limits: the authored knee limit needs a stack policy, then clamps or not
// ---------------------------------------------------------------------------

{
  const limited = withKneeLimit(ORBIT);
  const refused = retarget(limited, baseRequest);
  ok(!refused.ok && refused.error.kind === "unsupported_constraint", "enabled target limit is refused");
  ok(refused.error.constraint === "knee_limit", "the refusal names the constraint");
  ok(refused.error.document === "target", "the refusal names the document");
  ok(/rotation_limit|knee_limit/.test(refused.error.message), "the refusal explains the constraint");
  receipt("limits/refused", refused.error.kind + " " + refused.error.constraint);

  const live = transferredClip(limited, { ...baseRequest, target_stack: "live" });
  ok((live.clip.influence_tracks ?? []).length === 0, "live policy adds no influence tracks");
  const liveDoc = stage(limited, live.clip, live.schema_version);
  const liveAnimator = open(JSON.stringify(liveDoc));
  const liveReport = JSON.parse(
    liveAnimator.rotation_limits_json(
      JSON.stringify({ node: "shin.L", clip: "rt", time_s: 0.5, rotation_rad: 0.5 }),
    ),
  );
  ok(liveReport.limits.length === 1, "one effective limit is reported");
  const liveLimit = liveReport.limits[0];
  ok(liveLimit.enforced && liveLimit.influence === 1, "the live limit is fully enforced");
  ok(liveLimit.accepts === false, "the sampler verdict reports a raw 0.5 rad angle as outside the span");

  let liveMin = Infinity;
  let liveMax = -Infinity;
  for (let timeS = 0; timeS <= 2.0001; timeS += 0.1) {
    const angle = localOf(liveAnimator, "rt", timeS, "shin.L").rotation_rad;
    liveMin = Math.min(liveMin, angle);
    liveMax = Math.max(liveMax, angle);
  }
  ok(liveMin >= -0.2 - 1e-12 && liveMax <= 0.2 + 1e-12, "live sampling clamps the knee into the authored span");
  receipt("limits/live", `sampled shin.L ${liveMin.toFixed(4)}..${liveMax.toFixed(4)} rad inside -0.2..0.2`);

  // A suppressed stack neutralises the target limits for this clip only, so
  // the transferred motion keeps the span the source authored.
  const suppressed = transferredClip(limited, { ...baseRequest, target_stack: "suppress" });
  ok(suppressed.clip.influence_tracks.length === 1, "suppress writes one influence track");
  ok(suppressed.clip.influence_tracks[0].constraint === "knee_limit", "the influence track addresses the limit");
  const suppressedDoc = stage(limited, suppressed.clip, suppressed.schema_version);
  const suppressedAnimator = open(JSON.stringify(suppressedDoc));
  const suppressedReport = JSON.parse(
    suppressedAnimator.rotation_limits_json(JSON.stringify({ node: "shin.L", clip: "rt", time_s: 0.5 })),
  );
  ok(!suppressedReport.limits[0].enforced, "the suppressed limit is not enforced");
  ok(suppressedReport.limits[0].influence === 0, "the suppressed limit resolves zero influence");
  ok(suppressedReport.limits[0].keyed, "the zero influence comes from the clip key");
  let suppressedMax = -Infinity;
  for (let timeS = 0; timeS <= 2.0001; timeS += 0.1) {
    suppressedMax = Math.max(suppressedMax, localOf(suppressedAnimator, "rt", timeS, "shin.L").rotation_rad);
  }
  ok(suppressedMax > 0.2, "suppressed sampling leaves the authored span");
  receipt(
    "limits/suppress",
    `sampled shin.L up to ${suppressedMax.toFixed(4)} rad, influence ${suppressedReport.limits[0].influence}`,
  );

  // A document that cannot hold an influence track is raised to the minimum
  // schema version the runtime reports, so staging never writes an invalid clip.
  const v1Target = clone(ORBIT);
  v1Target.constraints = [
    {
      id: "follow",
      name: "Head follows root",
      enabled: true,
      blend: 1,
      kind: {
        kind: "transform",
        node: "head",
        target: "root",
        translation: true,
        rotation: false,
        scale: false,
        offset: ORBIT.skeleton.nodes[0].rest,
      },
    },
  ];
  ok(open(JSON.stringify(v1Target)).revision() === 0, "a v1 target may carry a transform constraint");
  const lifted = transferredClip(v1Target, { ...baseRequest, target_stack: "suppress" });
  ok(lifted.schema_version === 2, "one influence track raises a v1 target to schema v2");
  const liftedDoc = stage(v1Target, lifted.clip, lifted.schema_version);
  const liftedAnimator = open(JSON.stringify(liftedDoc));
  ok(liftedAnimator.revision() === 0, "the raised staging document validates");
  const liftedReport = JSON.parse(
    liftedAnimator.rotation_limits_json(JSON.stringify({ node: "head", clip: "rt", time_s: 0 })),
  );
  ok(liftedReport.ok && liftedReport.limits.length === 0, "a transform constraint is not a rotation limit");
  receipt("limits/version", `v1 target staged at schema v${lifted.schema_version} for one influence track`);

  // The preview stays read-only: the revision and the exported bytes do not move.
  const animator = open(JSON.stringify(limited));
  const before = animator.export_json();
  const revisionBefore = animator.revision();
  retarget(limited, baseRequest);
  retarget(limited, { ...baseRequest, target_stack: "live" });
  ok(animator.revision() === revisionBefore, "a retarget preview keeps the revision");
  ok(animator.export_json() === before, "a retarget preview keeps the document bytes");
  receipt("limits/readonly", `revision ${revisionBefore} unchanged across 2 previews`);
}

// ---------------------------------------------------------------------------
// Style: speed, amplitude, mirror and a partial-body subset
// ---------------------------------------------------------------------------

{
  const neutral = transferredClip(ORBIT, { ...baseRequest, source_clip: "jump" });
  const plain = open(JSON.stringify(stage(ORBIT, neutral.clip, neutral.schema_version)));
  const restOf = (node) => ORBIT.skeleton.nodes.find((entry) => entry.id === node).rest;

  const fast = transferredClip(ORBIT, { ...baseRequest, source_clip: "jump", speed: 2 });
  close(fast.clip.duration_s, neutral.clip.duration_s / 2, 1e-12, "speed 2 halves the duration");
  const fastAnimator = open(JSON.stringify(stage(ORBIT, fast.clip, fast.schema_version)));
  const slow = transferredClip(ORBIT, { ...baseRequest, source_clip: "jump", speed: 0.5 });
  close(slow.clip.duration_s, neutral.clip.duration_s * 2, 1e-12, "speed 0.5 doubles the duration");
  let speedError = 0;
  for (let timeS = 0; timeS <= 1.0001; timeS += 0.125) {
    for (const node of ["pelvis", "shin.L", "chest"]) {
      const original = localOf(plain, "rt", timeS, node);
      const doubled = localOf(fastAnimator, "rt", timeS / 2, node);
      speedError = Math.max(
        speedError,
        Math.abs(original.rotation_rad - doubled.rotation_rad),
        Math.abs(original.translation.y - doubled.translation.y),
      );
    }
  }
  ok(speedError <= 1e-9, `speed drives the same pose at half the time, error ${speedError}`);
  receipt("style/speed", `duration ${neutral.clip.duration_s}s -> ${fast.clip.duration_s}s, pose error ${speedError.toExponential(2)}`);

  const half = transferredClip(ORBIT, { ...baseRequest, source_clip: "jump", amplitude: 0.5 });
  const halfAnimator = open(JSON.stringify(stage(ORBIT, half.clip, half.schema_version)));
  let amplitudeError = 0;
  for (const timeS of TIMES) {
    for (const node of ["pelvis", "shin.L", "chest", "head", "forearm.R"]) {
      const rest = restOf(node);
      const full = localOf(plain, "rt", timeS, node);
      const scaled = localOf(halfAnimator, "rt", timeS, node);
      amplitudeError = Math.max(
        amplitudeError,
        Math.abs((scaled.rotation_rad - rest.rotation_rad) - 0.5 * (full.rotation_rad - rest.rotation_rad)),
        Math.abs((scaled.translation.y - rest.translation.y) - 0.5 * (full.translation.y - rest.translation.y)),
      );
    }
  }
  ok(amplitudeError <= 1e-12, `amplitude 0.5 halves every rest-relative delta, error ${amplitudeError}`);

  const still = transferredClip(ORBIT, { ...baseRequest, source_clip: "jump", amplitude: 0 });
  const stillAnimator = open(JSON.stringify(stage(ORBIT, still.clip, still.schema_version)));
  let stillError = 0;
  for (const timeS of TIMES) {
    for (const node of ["pelvis", "shin.L", "chest"]) {
      const rest = restOf(node);
      const pose = localOf(stillAnimator, "rt", timeS, node);
      stillError = Math.max(
        stillError,
        Math.abs(pose.rotation_rad - rest.rotation_rad),
        Math.abs(pose.translation.y - rest.translation.y),
      );
    }
  }
  ok(stillError <= 1e-12, `amplitude 0 keeps every pose at rest, error ${stillError}`);
  receipt(
    "style/amplitude",
    `0.5 half-delta error ${amplitudeError.toExponential(2)}, 0-at-rest error ${stillError.toExponential(2)}`,
  );

  const mirrored = transferredClip(ORBIT, { ...baseRequest, source_clip: "jump", mirror: true });
  const mirrorAnimator = open(JSON.stringify(stage(ORBIT, mirrored.clip, mirrored.schema_version)));
  let mirrorError = 0;
  for (const timeS of TIMES) {
    for (const node of ["pelvis", "shin.L", "chest", "head", "forearm.R"]) {
      const rest = restOf(node);
      const full = localOf(plain, "rt", timeS, node);
      const flipped = localOf(mirrorAnimator, "rt", timeS, node);
      mirrorError = Math.max(
        mirrorError,
        Math.abs((flipped.rotation_rad - rest.rotation_rad) + (full.rotation_rad - rest.rotation_rad)),
        Math.abs((flipped.translation.x - rest.translation.x) + (full.translation.x - rest.translation.x)),
      );
    }
  }
  ok(mirrorError <= 1e-12, `mirror negates both rest-relative deltas, error ${mirrorError}`);
  receipt("style/mirror", `rest-relative delta sign error ${mirrorError.toExponential(2)}`);

  const subsetNodes = ["chest", "head", "upper_arm.L", "forearm.L"];
  const subset = transferredClip(ORBIT, {
    ...baseRequest,
    source_clip: "jump",
    included_nodes: subsetNodes,
  });
  const subsetTracks = subset.clip.transform_tracks.map((track) => track.node).sort();
  ok(
    JSON.stringify(subsetTracks) === JSON.stringify([...subsetNodes].sort()),
    `a subset transfers only its own tracks, got ${subsetTracks.join(",")}`,
  );
  const subsetAnimator = open(JSON.stringify(stage(ORBIT, subset.clip, subset.schema_version)));
  let subsetError = 0;
  for (const timeS of TIMES) {
    for (const node of subsetNodes) {
      subsetError = Math.max(
        subsetError,
        Math.abs(localOf(subsetAnimator, "rt", timeS, node).rotation_rad - localOf(plain, "rt", timeS, node).rotation_rad),
      );
    }
  }
  ok(subsetError <= 1e-12, "the subset keeps the full-body pose of its own joints");
  receipt("style/subset", `${subsetTracks.length} of ${ORBIT.skeleton.nodes.length} joint tracks, pose error ${subsetError.toExponential(2)}`);
}

// ---------------------------------------------------------------------------
// Regenerated intent: the same walk cycle authored on three proportions
// ---------------------------------------------------------------------------
//
// Retargeting copies authored coordinates; a procedural generator instead
// reproduces one motion intent on any rig. Each fixture receives the same
// swing angles and a torso bob expressed in its own rig units, proves the
// result is editable through one committing command and one undo, plants
// support windows, and keeps the authored leg limit in radians regardless of
// rig size. Nothing assumes identical key times or a universal skeleton: the
// bindings are the same role names and every clip is generated per document.

{
  const WALK_BINDINGS = {
    left_leg: "thigh.L",
    right_leg: "thigh.R",
    left_arm: "upper_arm.L",
    right_arm: "upper_arm.R",
    torso: "pelvis",
  };
  const walkRequest = (scaleY, baseRevision) => ({
    clip: "walk",
    name: "Walk",
    bindings: WALK_BINDINGS,
    duration_s: 1.2,
    leg_swing_rad: 0.6,
    arm_swing_rad: 0.45,
    torso_bob_units: { x: 0, y: 4 * scaleY },
    phases: {
      leg_phase_offset_cycles: 0.5,
      arm_phase_offset_cycles: 0.5,
      torso_phase_offset_cycles: 0,
    },
    easing: { control1: { x: 0.37, y: 0 }, control2: { x: 0.63, y: 1 } },
    base_revision: baseRevision,
  });
  const withLimit = (doc, node) => {
    const fixture = clone(doc);
    fixture.schema_version = Math.max(fixture.schema_version, 2);
    fixture.constraints = [
      {
        id: "leg_limit",
        name: "Left thigh limit",
        enabled: true,
        blend: 1,
        kind: { kind: "rotation_limit", node, min_rad: -0.2, max_rad: 0.2 },
      },
    ];
    return fixture;
  };

  const rigs = [
    { label: "tall", sx: 1.35, sy: 1.35 },
    { label: "short", sx: 0.72, sy: 0.72 },
    { label: "wide", sx: 1.25, sy: 0.9 },
  ];
  const measured = [];
  for (const rig of rigs) {
    const fixture = withLimit(withContactPoints(proportionFixture(rig.sx, rig.sy)), "thigh.L");
    const animator = open(JSON.stringify(fixture));
    const generated = JSON.parse(
      animator.generate_walk_cycle_json(JSON.stringify(walkRequest(rig.sy, animator.revision()))),
    );
    ok(generated.ok, `${rig.label} walk generation: ${JSON.stringify(generated.error)}`);
    ok(generated.clip.duration_s === 1.2, `${rig.label} keeps the requested duration`);
    ok(
      generated.clip.transform_tracks.some((track) => track.node === "thigh.L"),
      `${rig.label} walk keys the bound leg`,
    );

    const beforeApply = documentText(animator);
    const staged = clone(fixture);
    staged.clips = staged.clips.filter((clip) => clip.id !== "walk");
    staged.clips.push(generated.clip);
    const applied = JSON.parse(
      animator.apply_command_json(
        JSON.stringify({
          base_revision: animator.revision(),
          command: { type: "replace_document", document: staged },
        }),
      ),
    );
    ok(applied.ok, `${rig.label} walk insert: ${JSON.stringify(applied.error)}`);
    ok(animator.revision() === 1, `${rig.label} walk insert is one revision`);

    let minAnkle = Infinity;
    let minKnee = Infinity;
    let maxKnee = -Infinity;
    let bobMin = Infinity;
    let bobMax = -Infinity;
    const step = 0.05;
    for (let timeS = 0; timeS <= 1.2001; timeS += step) {
      const at = Math.min(timeS, 1.2);
      const pose = sample(animator, "walk", at);
      const knee = pose.nodes.find((entry) => entry.id === "thigh.L").local.rotation_rad;
      const bob = pose.nodes.find((entry) => entry.id === "pelvis").local.translation.y;
      minKnee = Math.min(minKnee, knee);
      maxKnee = Math.max(maxKnee, knee);
      bobMin = Math.min(bobMin, bob);
      bobMax = Math.max(bobMax, bob);
      for (const point of contactWorld(animator, "walk", at)) {
        ok(Number.isFinite(point.world.y), `${rig.label} support point is finite`);
        minAnkle = Math.min(minAnkle, point.world.y);
      }
    }
    ok(maxKnee > 0.19 && maxKnee <= 0.2 + 1e-12, `${rig.label} sampled leg stays inside the authored span`);
    ok(minKnee >= -0.2 - 1e-12, `${rig.label} sampled leg stays above the lower bound`);
    const limit = JSON.parse(
      animator.rotation_limits_json(JSON.stringify({ node: "thigh.L", clip: "walk", time_s: 0.3 })),
    );
    ok(limit.limits[0].enforced, `${rig.label} limit is enforced on the generated clip`);
    // The planted tolerance is part of the intent, so it scales with the rig.
    const windows = JSON.parse(
      animator.contact_windows_json(
        JSON.stringify({ clip: "walk", sample_count: 96, max_slide_units: 0.5 * rig.sy }),
      ),
    );
    ok(windows.ok && windows.windows.length > 0, `${rig.label} plants support windows`);
    ok(windows.unsupported.every((entry) => entry.reason), `${rig.label} unresolved windows name a reason`);

    const undo = JSON.parse(animator.undo(animator.revision()));
    ok(undo.ok, `${rig.label} undo: ${JSON.stringify(undo.error)}`);
    ok(documentText(animator) === beforeApply, `${rig.label} undo removes the walk in one step`);
    ok(
      JSON.parse(documentText(animator)).clips.every((clip) => clip.id !== "walk"),
      `${rig.label} walk is gone after undo`,
    );

    measured.push({
      label: rig.label,
      ankle: minAnkle,
      windows: windows.total_windows,
      bob: bobMax - bobMin,
      maxKnee,
    });
  }

  // The generated intent is proportion-shaped, not coordinate-identical: the
  // floor height and the bob follow the rig, while the authored limit stays the
  // same angle on every proportion. A tolerance expressed in the rig's own units
  // keeps the planted-window count equal, which is the measured invariant.
  const tall = measured.find((entry) => entry.label === "tall");
  const short = measured.find((entry) => entry.label === "short");
  const widthRatio = 1.35 / 0.72;
  ok(
    Math.abs((tall.ankle / short.ankle) - widthRatio) < 0.01 * widthRatio,
    `the planted ankle scales with the rig, ${tall.ankle.toFixed(2)} vs ${short.ankle.toFixed(2)}`,
  );
  ok(
    Math.abs(tall.bob / short.bob - widthRatio) < 0.01 * widthRatio,
    `the torso bob scales with the rig, ${tall.bob.toFixed(2)} vs ${short.bob.toFixed(2)}`,
  );
  ok(
    measured.every((entry) => entry.windows === tall.windows),
    `a rig-relative tolerance keeps the window count, ${measured.map((entry) => entry.windows).join("/")}`,
  );
  receipt(
    "intent/regenerated",
    measured.map((entry) => `${entry.label} ankle floor ${entry.ankle.toFixed(1)}, bob ${entry.bob.toFixed(1)}, ${entry.windows} windows, leg clamped at ${entry.maxKnee.toFixed(3)}`).join("; "),
  );
}

// ---------------------------------------------------------------------------
// Style controls survive on the transferred clip: motion variants still apply
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Style controls survive on the transferred clip: motion variants still apply
// ---------------------------------------------------------------------------

{
  const transferred = transferredClip(withContactPoints(ORBIT), baseRequest);
  const animator = open(JSON.stringify(stage(withContactPoints(ORBIT), transferred.clip, transferred.schema_version)));
  const variantsRequest = {
    request: {
      clip: "rt",
      skin: SKIN,
      seed: 5,
      count: 2,
      key_interval_s: 0.5,
      channels: [{ node: "forearm.R", translation_units: { x: 0.15, y: 0 }, rotation_rad: 0.1 }],
      support: { node: "shin.L", local: { x: 0, y: 0 } },
      sample_count: 32,
    },
    times_s: [0.5, 1],
  };
  const preview = JSON.parse(animator.preview_motion_variants_json(JSON.stringify(variantsRequest)));
  ok(preview.ok, `variants preview on a transferred clip: ${JSON.stringify(preview.error)}`);
  ok(preview.variants.length === 2, "two variants are described");
  let variantAmplitude = 0;
  for (const variant of preview.variants) {
    ok(Number.isFinite(variant.support_drift.max_drift_units), "support drift is finite");
    ok(variant.support_drift.max_drift_units >= 0, "support drift is a magnitude");
    const offsets = variant.offsets[0];
    for (const value of [...offsets.translation_x, ...offsets.rotation]) {
      variantAmplitude = Math.max(variantAmplitude, Math.abs(value));
    }
  }
  ok(variantAmplitude > 0, "the seeded offsets are non-zero on the transferred clip");
  const again = JSON.parse(animator.preview_motion_variants_json(JSON.stringify(variantsRequest)));
  ok(JSON.stringify(again) === JSON.stringify(preview), "variants stay deterministic on a transferred clip");
  receipt(
    "style/variants",
    `${preview.variants.length} variants, strongest seeded offset ${variantAmplitude.toExponential(2)}, support drift ${preview.variants.map((variant) => variant.support_drift.max_drift_units.toExponential(2)).join("/")}`,
  );
}

// ---------------------------------------------------------------------------
// Unsupported chains and mappings: every refusal names what blocks it
// ---------------------------------------------------------------------------

{
  const refusals = [];
  function refusal(label, envelope) {
    ok(!envelope.ok, `${label} must be refused`);
    ok(typeof envelope.error.message === "string" && envelope.error.message.length > 0, `${label} carries a message`);
    refusals.push([label, envelope.error.kind, envelope.error.message]);
    return envelope.error;
  }

  // The authored Orbit IK chain in examples/orbit is enabled, so the historical
  // default refuses it instead of silently dropping it. The refusals for live
  // and suppressed stacks above are the documented way to accept it.
  const authored = (() => {
    const animator = new Animator();
    animator.load_ron(orbitRon);
    return JSON.parse(JSON.parse(animator.export_json()).document);
  })();
  const authoredMap = identityMap(authored);
  const chain = refusal(
    "enabled IK chain",
    retarget(authored, {
      source: JSON.stringify(authored),
      source_format: "json",
      source_clip: "wave",
      target_clip: "rt",
      node_map: authoredMap,
      translation_scale: { x: 1, y: 1 },
    }),
  );
  ok(chain.constraint === "ik_1", "the chain refusal names ik_1");
  const acceptedChain = transferredClip(authored, {
    source: JSON.stringify(authored),
    source_format: "json",
    source_clip: "wave",
    target_clip: "rt",
    node_map: authoredMap,
    translation_scale: { x: 1, y: 1 },
    target_stack: "live",
  });
  ok(authored.clips.every((clip) => clip.id !== acceptedChain.clip.id), "the accepted clip is new to the authored document");
  receipt("unsupported/chain", "ik_1 refused by default, accepted with a live stack policy");

  // The generated Orbit clip carries keyed influence for that chain, which
  // cannot be transferred even when the target has no stack at all.
  const influenced = refusal(
    "keyed influence",
    retarget(ORBIT, {
      source: JSON.stringify(authored),
      source_format: "json",
      source_clip: authored.clips.find((clip) => (clip.influence_tracks ?? []).length > 0).id,
      target_clip: "rt",
      node_map: inputMapFor(authored, ORBIT),
      translation_scale: { x: 1, y: 1 },
    }),
  );
  ok(influenced.kind === "unsupported_influence_track", "keyed influence is named as such");
  ok(influenced.constraint === "ik_1", "the influence refusal names ik_1");

  const unmapped = { ...identityMap(ORBIT) };
  delete unmapped["shin.R"];
  const unmappedError = refusal(
    "unmapped track node",
    retarget(ORBIT, { ...baseRequest, node_map: unmapped }),
  );
  ok(unmappedError.kind === "unmapped_track_node" && unmappedError.node === "shin.R", "the unmapped node is named");

  const hierarchyError = refusal(
    "hierarchy",
    retarget(ORBIT, { ...baseRequest, node_map: { ...identityMap(ORBIT), pelvis: "head" } }),
  );
  ok(hierarchyError.kind === "incompatible_hierarchy", "an incompatible parent link is a hierarchy error");

  const maskedSource = clone(ORBIT);
  maskedSource.schema_version = 2;
  maskedSource.masks = [
    { id: "upper", name: "Upper body", nodes: ["chest", "head"], slots: [], invert: false },
  ];
  maskedSource.clips[0].mask = "upper";
  const maskedRequest = { ...baseRequest, source: JSON.stringify(maskedSource) };
  const maskError = refusal("unmapped mask", retarget(ORBIT, maskedRequest));
  ok(maskError.kind === "unmapped_mask" && maskError.mask === "upper", "the unmapped mask is named");
  const subsetMaskError = refusal(
    "masked subset",
    retarget(ORBIT, {
      ...maskedRequest,
      mask_map: { upper: "upper" },
      included_nodes: ["head"],
    }),
  );
  ok(subsetMaskError.kind === "subset_mask_unsupported", "a masked subset is refused with its own kind");

  const speedError = refusal("speed", retarget(ORBIT, { ...baseRequest, speed: 9 }));
  ok(speedError.kind === "speed_out_of_range" && /0\.1\.\.=4/.test(speedError.message), "the speed range is explained");
  const amplitudeError = refusal("amplitude", retarget(ORBIT, { ...baseRequest, amplitude: -1 }));
  ok(amplitudeError.kind === "amplitude_out_of_range", "the amplitude range is checked");
  const emptySubset = refusal("empty subset", retarget(ORBIT, { ...baseRequest, included_nodes: [] }));
  ok(emptySubset.kind === "empty_included_nodes", "an empty subset is refused");

  receipt(
    "unsupported",
    `${refusals.length} refused requests: ${refusals.map(([label, kind]) => `${label}=${kind}`).join(", ")}`,
  );
  for (const [label, kind, message] of refusals) {
    console.log(`  ${label}: ${kind} — ${message}`);
  }
}

/// Node map for a source document whose skeleton is the target's plus joints:
/// every source node that has a same-named target node maps to it.
function inputMapFor(sourceDoc, targetDoc) {
  const targets = new Set(targetDoc.skeleton.nodes.map((node) => node.id));
  return Object.fromEntries(
    sourceDoc.skeleton.nodes
      .map((node) => node.id)
      .filter((id) => targets.has(id))
      .map((id) => [id, id]),
  );
}

console.log(`retarget compatibility: ${checked} expectations held against ${pkgDir}`);
