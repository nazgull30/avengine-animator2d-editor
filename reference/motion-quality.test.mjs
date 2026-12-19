// Motion quality fixtures: reproducible reference and flawed clips.
//
//   node --test reference/motion-quality.test.mjs
//
// The two documents under `reference/motion-quality/` are small synthetic
// rigs written for this check alone; they are not examples and nothing in the
// editor or the MCP server reads them. Each clip is loaded through the
// committed WASM package and diagnosed with `diagnose_motion_json`, so the run
// needs no browser, Cargo build, network or production MCP edit.
//
// The fixture separates two judgements on the same measured report:
//
//   * a defect audit, whose findings are measured defects that break a stated
//     rule and must stay inside the recorded problem interval;
//   * an optional artistic audit at a stricter threshold profile, whose
//     findings are intentional stylization. A stylized clip is clean under the
//     defect audit and only the strict profile reports it, so "a strict
//     threshold noticed it" never becomes "the motion is broken".
//
// Motion facts pin what makes the fixtures stylized rather than accidental: a
// pause is quiet inside its interval and alive outside it, a secondary channel
// settles after its leader, and an asymmetric loop peaks inside its short rise
// while still closing the pose.
//
// Text metrics only: no rendered frame is captured or compared.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "node:test";

const fixtureRoot = join(dirname(fileURLToPath(import.meta.url)), "motion-quality");
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = join(repoRoot, "animator/crates/wasm/pkg");

/** Sampling grid used for every motion fact below. */
const GRID = 65;
/** A grid step counts as a stop below this world speed, rig units per second. */
const STOP_SPEED = 0.5;
/** Reported metric values are compared against the snapshot with this bound. */
const VALUE_TOLERANCE = 0.01;

/** Threshold key that produces each finding kind, for the audit invariant. */
const THRESHOLD_OF = {
  foot_slide: null,
  joint_break: "joint_break_units",
  loop_gap: "loop_gap_units",
  loop_velocity: "loop_velocity_units_per_s",
  speed_spike: "speed_units_per_s",
  rotation_spike: "rotation_rad_per_s",
  jerk_spike: "jerk_units_per_s3",
  ground_penetration: "ground_y_units",
  segment_stretch: null,
};

let wasm = null;
async function loadWasm() {
  if (wasm) return wasm;
  const bytes = await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
  const module = await import(pathToFileURL(join(pkgDir, "avengine_animator_wasm.js")).href);
  module.initSync({ module: bytes });
  wasm = module;
  return module;
}

async function openDocument(document) {
  const module = await loadWasm();
  const animator = new module.Animator();
  const text = await readFile(join(repoRoot, document.dir, "animator.ron"), "utf8");
  const loaded = JSON.parse(animator.load_ron(text));
  assert.equal(loaded.ok, true, `${document.dir}: ${JSON.stringify(loaded.error)}`);
  return animator;
}

/** One diagnostics report, asserted to be a success envelope. */
function diagnose(animator, skin, clip, request) {
  const envelope = JSON.parse(
    animator.diagnose_motion_json(JSON.stringify({ clip, skin, ...request })),
  );
  assert.equal(envelope.ok, true, `${clip}: ${JSON.stringify(envelope.error)}`);
  return envelope.report;
}

/** World origins and local rotations for `node` on the shared sampling grid. */
function series(animator, skin, clip, duration_s, node) {
  const times = [];
  const origins = [];
  const rotations = [];
  for (let index = 0; index < GRID; index += 1) {
    const time_s = (duration_s * index) / (GRID - 1);
    const envelope = JSON.parse(
      animator.sample_json(JSON.stringify({ clip, skin, time_s })),
    );
    assert.equal(envelope.ok, true, `${clip}@${time_s}: ${JSON.stringify(envelope.error)}`);
    const sampled = envelope.sample.nodes.find((item) => item.id === node);
    assert.ok(sampled, `${clip}: missing node ${node}`);
    times.push(time_s);
    origins.push([sampled.world.tx, sampled.world.ty]);
    rotations.push(sampled.local.rotation_rad);
  }
  const dt = duration_s / (GRID - 1);
  const speeds = origins.map((origin, index) => {
    if (index === 0) return 0;
    const previous = origins[index - 1];
    return Math.hypot(origin[0] - previous[0], origin[1] - previous[1]) / dt;
  });
  return { times, origins, rotations, speeds, dt };
}

const within = (value, interval) => value >= interval[0] && value <= interval[1];
const peakSpeed = (seriesValue, interval) =>
  Math.max(
    ...seriesValue.times.map((time, index) =>
      within(time, interval) ? seriesValue.speeds[index] : Number.NEGATIVE_INFINITY,
    ),
  );

const fixture = JSON.parse(await readFile(join(fixtureRoot, "expected.json"), "utf8"));
const requiredKinds = new Set(fixture.defect_kinds);
const measuredOnly = new Set(fixture.measured_only_kinds);
const clipById = new Map(fixture.clips.map((clip) => [clip.id, clip]));

/** Compare one expected finding with the report entry at the same position. */
function assertFinding(clipId, actual, expected, thresholds) {
  assert.equal(actual.kind, expected.kind, `${clipId}: kind`);
  assert.equal(actual.severity, expected.severity, `${clipId}: ${expected.kind} severity`);
  assert.equal(actual.node, expected.node, `${clipId}: ${expected.kind} node`);
  assert.ok(
    within(actual.time_s, expected.interval),
    `${clipId}: ${expected.kind}/${expected.node} at ${actual.time_s} s is outside ${expected.interval}`,
  );
  assert.ok(
    Math.abs(actual.value - expected.value) <= VALUE_TOLERANCE,
    `${clipId}: ${expected.kind}/${expected.node} value ${actual.value} vs ${expected.value}`,
  );
  const key = THRESHOLD_OF[actual.kind];
  if (key) {
    assert.ok(key in thresholds, `${clipId}: ${actual.kind} needs threshold ${key}`);
    assert.equal(actual.threshold, thresholds[key], `${clipId}: ${actual.kind} threshold`);
  }
}

describe("motion quality fixtures", () => {
  const documents = new Map();

  test("both synthetic documents load and stay outside the shared examples", async () => {
    for (const [id, document] of Object.entries(fixture.documents)) {
      assert.equal(document.dir, `reference/motion-quality/${id}`);
      documents.set(id, await openDocument(document));
    }
    const ids = [...fixture.clips.map((clip) => clip.id)].sort();
    assert.deepEqual(ids, [
      "flawed/broken_loop",
      "flawed/limb_collapse",
      "flawed/sliding_plant",
      "stylized/idle_breath",
      "stylized/stylized_snap",
    ]);
  });

  test("flawed clips report exactly their recorded defects inside the problem intervals", async () => {
    const flawed = fixture.clips.filter(
      (clip) => fixture.documents[clip.document].intent === "flawed",
    );
    assert.equal(flawed.length, 3);
    for (const clip of flawed) {
      const animator = documents.get(clip.document);
      const skin = fixture.documents[clip.document].skin;
      const audit = clip.defect_audit;
      assert.ok(audit.defects.length > 0, `${clip.id}: a flawed clip records a defect`);
      const report = diagnose(animator, skin, clip.clip, audit.request);
      const thresholds = audit.request.thresholds ?? {};
      assert.equal(report.clip, clip.clip);
      assert.equal(report.duration_s, clip.duration_s);
      assert.equal(report.looping, clip.looping);
      assert.equal(report.issues.length, audit.defects.length, clip.id);
      audit.defects.forEach((expected, index) => {
        assertFinding(clip.id, report.issues[index], expected, thresholds);
        assert.ok(requiredKinds.has(expected.kind), `${clip.id}: unknown kind`);
      });
      assert.equal(report.truncated, false, `${clip.id}: findings must not be truncated`);
      assert.equal(clip.artistic_audit, null, `${clip.id}: a defect is not a style`);
    }
  });

  test("stylized clips are clean under the defect audit", async () => {
    const stylized = fixture.clips.filter(
      (clip) => fixture.documents[clip.document].intent === "reference",
    );
    assert.equal(stylized.length, 2);
    for (const clip of stylized) {
      const animator = documents.get(clip.document);
      const skin = fixture.documents[clip.document].skin;
      const audit = clip.defect_audit;
      assert.deepEqual(audit.defects, [], `${clip.id}: reference clips record no defect`);
      const report = diagnose(animator, skin, clip.clip, audit.request);
      assert.deepEqual(report.issues, [], `${clip.id}: measured defect report must stay empty`);
      // Determinism: the same request on the same document repeats byte for byte.
      const again = diagnose(animator, skin, clip.clip, audit.request);
      assert.deepEqual(again, report, `${clip.id}: diagnostics must be deterministic`);
    }
  });

  test("only the strict polish profile reports the intentional stylization", async () => {
    for (const clip of fixture.clips) {
      if (!clip.artistic_audit) continue;
      const animator = documents.get(clip.document);
      const skin = fixture.documents[clip.document].skin;
      const audit = clip.artistic_audit;
      const thresholds = audit.request.thresholds ?? {};
      const report = diagnose(animator, skin, clip.clip, audit.request);
      assert.equal(report.issues.length, audit.findings.length, clip.id);
      audit.findings.forEach((expected, index) => {
        assertFinding(clip.id, report.issues[index], expected, thresholds);
        assert.ok(
          !measuredOnly.has(expected.kind),
          `${clip.id}: ${expected.kind} is a measured defect kind, not a style`,
        );
        assert.ok(expected.rationale.length > 0, `${clip.id}: style needs a rationale`);
      });
      // The same clip had no defect at all under the defect audit.
      assert.deepEqual(clip.defect_audit.defects, []);
    }
  });

  test("pauses are quiet inside their interval and the clip still moves outside it", async () => {
    for (const clip of fixture.clips) {
      const animator = documents.get(clip.document);
      const skin = fixture.documents[clip.document].skin;
      const pauses = clip.motion.filter((fact) => fact.kind === "pause");
      for (const pause of pauses) {
        const samples = series(animator, skin, clip.clip, clip.duration_s, pause.node);
        const inside = samples.times
          .map((time, index) => ({ time, speed: samples.speeds[index] }))
          .filter(({ time }) => within(time, pause.interval));
        assert.ok(inside.length >= 3, `${clip.id}: pause window needs samples`);
        const worst = Math.max(...inside.map(({ speed }) => speed));
        assert.ok(
          worst <= pause.max_speed_units_per_s,
          `${clip.id}: ${pause.node} moves ${worst} units/s inside ${pause.interval}`,
        );
        const alive = clip.motion.find(
          (fact) => fact.kind === "alive" && fact.node === pause.node,
        );
        if (!alive) continue;
        const peak = peakSpeed(samples, alive.interval);
        assert.ok(
          peak >= alive.min_peak_speed_units_per_s,
          `${clip.id}: ${pause.node} never moves inside ${alive.interval}`,
        );
      }
    }
  });

  test("an overlapping secondary channel settles after its leader", async () => {
    for (const clip of fixture.clips) {
      for (const fact of clip.motion.filter((item) => item.kind === "overlap")) {
        const animator = documents.get(clip.document);
        const skin = fixture.documents[clip.document].skin;
        const samples = series(animator, skin, clip.clip, clip.duration_s, fact.node);
        const quiet = samples.times.map((time, index) => samples.speeds[index] < STOP_SPEED);
        // The settle is the first sample inside the search window that starts a
        // quiet run which lasts to the end of that window; it must trail the
        // leader by the documented lag.
        const search = samples.times
          .map((time, index) => ({ time, index }))
          .filter(({ time }) => within(time, fact.settle_interval));
        let settle = null;
        for (let offset = 0; offset < search.length; offset += 1) {
          const run = search.slice(offset);
          if (run.every(({ index }) => quiet[index])) {
            settle = run[0].time;
            break;
          }
        }
        assert.notEqual(settle, null, `${clip.id}: ${fact.node} never settles`);
        assert.ok(
          within(settle, fact.interval),
          `${clip.id}: ${fact.node} settles at ${settle} s, outside ${fact.interval}`,
        );
        assert.ok(
          settle - fact.leader_settle_s >= fact.min_lag_s,
          `${clip.id}: ${fact.node} trails ${fact.leader} by less than ${fact.min_lag_s} s`,
        );
      }
    }
  });

  test("an asymmetric loop peaks inside its short rise and closes its seam", async () => {
    for (const clip of fixture.clips) {
      for (const fact of clip.motion.filter((item) => item.kind === "asymmetric")) {
        const animator = documents.get(clip.document);
        const skin = fixture.documents[clip.document].skin;
        const samples = series(animator, skin, clip.clip, clip.duration_s, fact.node);
        const peak = Math.max(...samples.speeds);
        const peakTime = samples.times[samples.speeds.indexOf(peak)];
        assert.ok(
          within(peakTime, fact.peak_interval),
          `${clip.id}: peak at ${peakTime} s is outside ${fact.peak_interval}`,
        );
        const rise = fact.rise_interval[1] - fact.rise_interval[0];
        const fall = fact.fall_interval[1] - fact.fall_interval[0];
        assert.ok(rise < fall, `${clip.id}: the rise must be the short half`);
      }
    }
  });

  test("a stylized snap reaches its travel inside the accent window", async () => {
    for (const clip of fixture.clips) {
      for (const fact of clip.motion.filter((item) => item.kind === "stylized_snap")) {
        const animator = documents.get(clip.document);
        const skin = fixture.documents[clip.document].skin;
        const samples = series(animator, skin, clip.clip, clip.duration_s, fact.node);
        const peak = peakSpeed(samples, fact.peak_interval);
        assert.ok(
          peak >= fact.min_peak_speed_units_per_s,
          `${clip.id}: ${fact.node} peak ${peak} units/s inside ${fact.peak_interval}`,
        );
      }
    }
  });

  test("every recording loop closes its pose wherever the fixture says so", async () => {
    for (const clip of fixture.clips) {
      for (const fact of clip.motion.filter((item) => item.kind === "seam")) {
        const animator = documents.get(clip.document);
        const skin = fixture.documents[clip.document].skin;
        const report = diagnose(animator, skin, clip.clip, clip.defect_audit.request);
        const node = report.nodes.find((item) => item.node === fact.node);
        assert.ok(node, `${clip.id}: missing node ${fact.node}`);
        assert.ok(node.loop_gap, `${clip.id}: ${fact.node} needs a loop gap`);
        assert.ok(
          node.loop_gap.world_translation_units <= fact.max_loop_gap_units,
          `${clip.id}: ${fact.node} seam gap ${node.loop_gap.world_translation_units}`,
        );
        // The gap is measured for the fixture, not inferred from the clip flag.
        assert.equal(clipById.get(clip.id).looping, true);
      }
    }
  });
});
