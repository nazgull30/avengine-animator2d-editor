// Independent acceptance run for one authoring brief on the standalone MCP surface.
//
//   node --test animator/mcp/tests/acceptance-brief.mjs
//
// Nothing here imports the motion, repair, storyboard or project layers. Every
// step is one newline-delimited JSON-RPC request to a freshly spawned
// `node animator/mcp/server.mjs`, so the run measures what a host sees: the
// committed `crates/wasm/pkg` module, the advertised tool schemas and the real
// answer bytes.
//
// The brief is concrete: a snappy 1.15x tempo wave, then a generated walk loop
// whose `phases` object is omitted, so the generator's documented defaults have
// to author the alternating paired walk on the humanoid reference rig. The same
// loop is also generated with the default object spelled out, so the omitted
// form and the explicit one are read side by side. Both are read back frame by
// frame through `animator_sample`, so opposing arm swing, foot lift, the
// planted-foot window, ground speed and footfall timing are measured rather than
// assumed. The repair scene uses the committed flawed motion-quality fixture,
// whose `sliding_plant` clip carries one measured foot slide.
//
// Covered, in order, across four server processes:
//
//   1. cold run: parametric brief discovery, a preview that writes nothing, the
//      briefed wave clip, the default walk and its explicit-phase twin, the
//      aggregated report and one atomic project save;
//   2. cold reopen: the saved file loads from disk with the saved SHA-256, its
//      clips are the ones the earlier session wrote, and two native storyboards
//      render the authored motion into sheets under `runs/acceptance/sheets/`;
//   3. cold repair: the measured defect, one bounded scoped repair, a bone lock
//      that refuses the same repair without writing, two undos that restore the
//      repaired and then the original document exactly, and one save;
//   4. cold reopen of the repaired file: the saved bytes match and the reported
//      foot slide is gone.
//
// Measurements are kept apart: each scene records its own cold start, first
// call, warm call times, tool calls and text/image bytes. Provider tokens are
// recorded only if a provider is directly observable, which it is not here, so
// the receipt says so instead of estimating them.
//
// A reusable copy of this run writes `runs/acceptance/receipt.md`,
// `runs/acceptance/measurements.json`, the saved projects and the sheets. The
// sheets and the project folder are the hand-off for an independent visual
// review; `runs/acceptance/work/brief` is also what the separate human UI check
// `animator/editor/tests/acceptance-ui-polish.mjs` opens without any MCP
// connection.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { decodePng, paintMetrics } from "../../editor/tests/png-metrics.mjs";
import { readLabelText } from "../image-labels.mjs";
import { resolveSidecar } from "../native-preview-discovery.mjs";
import { openMcpServer } from "./stdio-client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const runRoot = process.env.AVENGINE_ANIMATOR_ACCEPTANCE_ROOT
  ? resolve(process.env.AVENGINE_ANIMATOR_ACCEPTANCE_ROOT)
  : join(repoRoot, "runs/acceptance");
const projectRoot = join(runRoot, "work");
const sheetRoot = join(runRoot, "sheets");
const briefProject = "brief";
const repairProject = "repair";
const BRIEF_FILE = `${briefProject}/animator.ron`;
const REPAIR_FILE = `${repairProject}/animator.ron`;

const HUMAN = await readFile(join(repoRoot, "reference/humanoid/animator.ron"), "utf8");
const FLAWED = await readFile(
  join(repoRoot, "reference/motion-quality/flawed/animator.ron"),
  "utf8",
);
const SKIN = "humanoid";
const BENCH_SKIN = "bench";

/** The motion brief one client hands over: a short, snappy greeting wave. */
const WAVE_BRIEF = Object.freeze({
  template: "gesture_wave",
  controls: {
    clip: "wave_brief",
    style: "snappy",
    amplitude: 1.2,
    timing: { tempo: 1.15 },
  },
});

/**
 * The generated loop the brief continues into: one second with a torso bob.
 *
 * `phases` is omitted on purpose. The generator's documented default is
 * `leg = 0.5`, `arm = 0.5`, `torso = 0.25`, so a plain paired walk alternates
 * its legs and counter-swings its arms without a phase argument. The explicit
 * object is still exercised beside it (`WALK_EXPLICIT_REQUEST`), so both paths
 * are read on the same rig in the same run.
 */
const WALK_REQUEST = Object.freeze({
  clip: "walk_brief",
  name: "Walk Brief",
  bindings: {
    left_leg: "thigh_l",
    right_leg: "thigh_r",
    left_arm: "upper_arm_l",
    right_arm: "upper_arm_r",
    torso: "chest",
  },
  duration_s: 1.0,
  leg_swing_rad: 0.5,
  arm_swing_rad: 0.3,
  arm_counter_swing: true,
  lift_units: 1.5,
  torso_bob_units: { x: 0.0, y: 0.15 },
  easing: { control1: { x: 0.37, y: 0.0 }, control2: { x: 0.63, y: 1.0 } },
});

/**
 * The explicit twin of the same loop: the documented default object spelled
 * out. It must author the identical walk, which is what makes the omitted
 * form safe to rely on.
 */
const WALK_EXPLICIT_REQUEST = Object.freeze({
  ...WALK_REQUEST,
  clip: "walk_explicit",
  name: "Walk Explicit",
  phases: {
    leg_phase_offset_cycles: 0.5,
    arm_phase_offset_cycles: 0.5,
    torso_phase_offset_cycles: 0.25,
  },
});

/**
 * Times the explicit twin is compared at: the loop start, the two passing
 * quarters and the opposite stance. Together they land on both feet's lowest
 * frames and on both arm extremes, so an equal reading there means the omitted
 * object and the spelled-out one authored the same walk.
 */
const WALK_EXPLICIT_COMPARE_TIMES = Object.freeze([0, 0.25, 0.5, 0.75]);

/** 24 fps grid the walk loop is sampled on for the gait reading. */
const WALK_FPS = 24;
const WALK_FRAME_COUNT = 24;
/**
 * Every second frame over the whole cycle. The sampler reply carries the whole
 * filtered store, so a one-frame grid would spend the text budget the scene
 * is held to; two frames still resolve each foot's lowest sampled frame, the
 * planted window and the seam at the closing frame.
 */
const WALK_SAMPLE_STEP = 2;
const WALK_FRAME_TIMES = Array.from(
  { length: WALK_FRAME_COUNT / WALK_SAMPLE_STEP + 1 },
  (_, index) => (index * WALK_SAMPLE_STEP) / WALK_FPS,
);
/**
 * Six storyboard cells across the whole cycle: the loop start, the passing
 * quarter, frame 13, the opposite stance, the opposite passing quarter and the
 * seam. Sampling `representative` frames clustered on frames 11-13 instead and
 * never showed a contact, an opposing stance or the seam.
 */
const WALK_STORYBOARD_TIMES = Object.freeze([
  0,
  0.25,
  13 / WALK_FPS,
  0.5,
  0.75,
  1,
]);

/** The one threshold profile the diagnostics are judged against. */
const WALK_THRESHOLDS = Object.freeze({
  joint_break_units: 0.5,
  loop_gap_units: 0.5,
  loop_velocity_units_per_s: 2.0,
  speed_units_per_s: 500.0,
});
const PLANT_THRESHOLDS = Object.freeze({ joint_break_units: 0.5, speed_units_per_s: 500 });
const PLANT_WINDOWS = Object.freeze([
  { node: "tip", start_s: 0.3, end_s: 0.9, max_slide_units: 1 },
]);
const DRIFT_COMMAND = Object.freeze({
  type: "correct_contact_drift",
  clip: "sliding_plant",
  skin: BENCH_SKIN,
  node: "tip",
  start_s: 0.3,
  end_s: 0.9,
});
const IMAGE_BUDGET = Object.freeze({ max_pixels: 400_000, max_bytes: 300_000 });

/** Ceilings the run holds itself to; a breach is a finding, not noise. */
const LIMITS = Object.freeze({
  cold_start_ms: 20_000,
  first_call_ms: 20_000,
  warm_call_ms: 30_000,
  // The reopen scene reads two walks now, so the byte ceiling carries the
  // default walk, its explicit-phase twin and both sheets. It is a regression
  // catcher, not a budget.
  tool_calls: 70,
  text_bytes: 500_000,
  image_bytes: 400_000,
});

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const round = (value) => Math.round(value * 10) / 10;
const median = (values) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
};

/** One measured MCP session over the real stdio server. */
async function openSession(scene, env) {
  const started = performance.now();
  const server = await openMcpServer({ env });
  const coldStartMs = performance.now() - started;
  const calls = [];
  let first = true;
  const spawn = starting => ({
    scene,
    tool: "server_spawn",
    phase: "cold",
    ms: round(starting.coldStartMs),
    text_bytes: 0,
    image_bytes: 0,
  });
  const call = async (name, args = {}) => {
    const phase = first ? "cold" : "warm";
    first = false;
    const began = performance.now();
    const result = await server.callRaw(name, args);
    const ms = performance.now() - began;
    const text = (result.content ?? [])
      .filter(part => part.type === "text")
      .map(part => part.text ?? "")
      .join("\n");
    const images = (result.content ?? []).filter(part => part.type === "image");
    const imageBytes = images.reduce(
      (total, part) => total + Buffer.from(part.data ?? "", "base64").length,
      0,
    );
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`${name} replied with non-JSON text: ${text.slice(0, 200)}`);
    }
    const entry = {
      scene,
      tool: name,
      phase,
      ms: round(ms),
      text_bytes: Buffer.byteLength(text, "utf8"),
      image_bytes: imageBytes,
      ok: body.ok !== false && result.isError !== true,
    };
    calls.push(entry);
    return { body, text, textBytes: entry.text_bytes, imageBytes, images, isError: entry.ok === false };
  };
  /** Call one tool and require its success envelope. */
  const ok = async (name, args) => {
    const answer = await call(name, args);
    assert.equal(answer.body.ok, true, `${name} failed: ${answer.text.slice(0, 400)}`);
    return answer;
  };
  /** Call one tool and require a refusal with the named error code. */
  const refused = async (name, args, code) => {
    const answer = await call(name, args);
    assert.equal(answer.body.ok, false, `${name} was expected to refuse`);
    assert.equal(answer.body.error?.code, code, answer.text.slice(0, 400));
    return answer;
  };
  const snapshot = async () => (await ok("animator_inspect", { mode: "snapshot" })).body;
  return {
    spawn: spawn({ coldStartMs }),
    calls,
    call,
    ok,
    refused,
    snapshot,
    close: () => server.close(),
  };
}

/** The environment every session inherits: two scoped roots, one sidecar. */
function acceptanceEnv(sidecar) {
  return {
    AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: projectRoot,
    ...(sidecar
      ? {
          AVENGINE_ANIMATOR_NATIVE_PREVIEW: sidecar,
          AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: projectRoot,
        }
      : {}),
  };
}

/** Everything measured for one scene, split by cold and warm work. */
function summarize(scene, spawnEntry, calls) {
  const own = calls.filter(entry => entry.scene === scene && entry.tool !== "server_spawn");
  const warm = own.filter(entry => entry.phase === "warm");
  const firstCall = own.find(entry => entry.phase === "cold");
  return {
    scene,
    cold_start_ms: spawnEntry.ms,
    first_call_ms: firstCall ? firstCall.ms : 0,
    warm_calls: warm.length,
    warm_total_ms: round(warm.reduce((total, entry) => total + entry.ms, 0)),
    warm_median_ms: round(median(warm.map(entry => entry.ms))),
    warm_max_ms: round(warm.reduce((best, entry) => Math.max(best, entry.ms), 0)),
    tool_calls: own.length,
    text_bytes: own.reduce((total, entry) => total + entry.text_bytes, 0),
    image_bytes: own.reduce((total, entry) => total + entry.image_bytes, 0),
    tools: own.map(entry => entry.tool),
  };
}

/** A decoded sheet, its cells and the frame map a reviewer can read. */
function sheetOf(answer) {
  const image = answer.images[0];
  assert.ok(image, "the storyboard reply carries one image");
  const buffer = Buffer.from(image.data, "base64");
  const decoded = decodePng(buffer);
  const layout = answer.body.layout;
  assert.equal(decoded.width, layout.width);
  assert.equal(decoded.height, layout.height);
  const band = layout.caption_height ?? 0;
  const cellHashes = [];
  for (let index = 0; index < layout.columns * layout.rows; index += 1) {
    const column = index % layout.columns;
    const row = Math.floor(index / layout.columns);
    const rgba = Buffer.alloc(layout.cell_width * layout.cell_height * 4);
    for (let y = 0; y < layout.cell_height; y += 1) {
      const from = ((row * (layout.cell_height + band) + y) * decoded.width + column * layout.cell_width) * 4;
      decoded.pixels.copy(rgba, y * layout.cell_width * 4, from, from + layout.cell_width * 4);
    }
    cellHashes.push({
      hash: createHash("sha256").update(rgba).digest("hex").slice(0, 16),
      paint: paintMetrics({ width: layout.cell_width, height: layout.cell_height, pixels: rgba }),
    });
  }
  const labels = readLabelText(decoded, {
    layout,
    geometry: answer.body.labels.geometry,
    chips: answer.body.frames.map(frame => frame.label_chip),
  });
  return { buffer, decoded, layout, cellHashes, labels };
}

/**
 * Read the generated walk back from `animator_sample` alone.
 *
 * The reading answers the acceptance questions about the clip the brief
 * produced: do the arms swing against each other, how high does each foot lift,
 * how long is the planted window, how fast does the ground move under it, does
 * the planted foot hold still in the locomotion frame, when do the footfalls
 * land, and do the omitted phases author the same walk as the documented
 * explicit object. Nothing here imports the generator, the motion repair or the
 * storyboard planner: every number is sampler output over the same standalone
 * surface a host uses.
 */
async function measureWalk(session) {
  const snapshot = await session.snapshot();
  const rest = new Map(
    snapshot.document.skeleton.nodes.map(node => [node.id, node.rest.rotation_rad]),
  );
  const nodes = ["foot_l", "foot_r", "upper_arm_l", "upper_arm_r"];
  const tracks = new Map(nodes.map(id => [id, []]));
  const sampleAt = async time => {
    const answer = await session.ok("animator_sample", {
      clip: WALK_REQUEST.clip,
      skin: SKIN,
      time_s: time,
      nodes,
    });
    for (const entry of answer.body.sample.nodes) {
      tracks.get(entry.id).push({
        time_s: time,
        x: entry.world.tx,
        y: entry.world.ty,
        rotation: entry.local.rotation_rad,
      });
    }
  };
  for (const time of WALK_FRAME_TIMES) await sampleAt(time);
  const swingOf = id => tracks.get(id).map(point => point.rotation - rest.get(id));
  const leftArm = swingOf("upper_arm_l");
  const rightArm = swingOf("upper_arm_r");
  const amplitude = values => Math.max(...values.map(Math.abs));
  const opposing = leftArm.filter((value, index) => value * rightArm[index] < 0).length;

  const footOf = id => {
    const points = [...tracks.get(id)].sort((left, right) => left.time_s - right.time_s);
    const heights = points.map(point => point.y);
    const floor = Math.min(...heights);
    const ceiling = Math.max(...heights);
    const lift = ceiling - floor;
    // A foot is planted while it stays within a quarter of its own lift of the
    // lowest sample. A percentage of the lift is the stable band: the clamp on
    // an over-reached stance keeps the ankle near the floor for a quarter of
    // the cycle, and a tighter band fell between one and two samples on the
    // two-frame grid, which read a zero-length stance and a zero stride.
    const band = floor + Math.max(0.01, lift * 0.25);
    const contact = points.filter(point => point.y <= band);
    // A contact window that straddles the loop seam is one window, so the
    // samples after the seam are unwrapped into the previous cycle.
    const straddles =
      Math.max(...contact.map(point => point.time_s)) -
        Math.min(...contact.map(point => point.time_s)) >
      WALK_REQUEST.duration_s / 2;
    const window = contact
      .map(point => ({
        ...point,
        window_s:
          straddles && point.time_s > WALK_REQUEST.duration_s / 2
            ? point.time_s - WALK_REQUEST.duration_s
            : point.time_s,
      }))
      .sort((left, right) => left.window_s - right.window_s);
    const first = window[0];
    const last = window[window.length - 1];
    const span = straddles ? last.window_s - first.window_s : last.time_s - first.time_s;
    // A planted foot travels with the cycle, so the locomotion frame is the one
    // where `x + speed * time` stays constant: that is the ground the foot is
    // planted on, not the moving rig root.
    const speed = span > 0 ? -(last.x - first.x) / span : 0;
    const ground = window.map(point => point.x + speed * point.window_s);
    return {
      lowest_frame: Math.round(points[heights.indexOf(floor)].time_s * WALK_FPS),
      lift: Math.round(lift * 100) / 100,
      stance_frames: window.length,
      contact_s: Math.round(span * 1000) / 1000,
      speed: Math.round(speed * 100) / 100,
      stride: Math.round(speed * WALK_REQUEST.duration_s * 100) / 100,
      planted_drift: Math.round((Math.max(...ground) - Math.min(...ground)) * 100) / 100,
    };
  };
  const leftCoarse = footOf("foot_l");
  const rightCoarse = footOf("foot_r");
  // The two-frame grid can miss a contact by one frame, so the frame either
  // side of each coarse low sample is read before the reading is taken. This
  // keeps the walk read inside the scene's text ceiling.
  for (const coarse of [leftCoarse.lowest_frame, rightCoarse.lowest_frame]) {
    for (const frame of [coarse - 1, coarse + 1]) {
      if (frame < 0 || frame > WALK_FRAME_COUNT) continue;
      if (WALK_FRAME_TIMES.includes(frame / WALK_FPS)) continue;
      await sampleAt(frame / WALK_FPS);
    }
  }
  const leftFoot = footOf("foot_l");
  const rightFoot = footOf("foot_r");
  const gapFrames = Math.abs(leftFoot.lowest_frame - rightFoot.lowest_frame);
  const contactFrames = Math.min(gapFrames, WALK_FRAME_COUNT - gapFrames);
  const contactSeparation = contactFrames / WALK_FPS;
  const seamTrack = [...tracks.get("foot_l")].sort((left, right) => left.time_s - right.time_s);
  const seamStart = seamTrack[0];
  const seamEnd = seamTrack[seamTrack.length - 1];
  const seamGap = Math.max(
    Math.abs(seamStart.x - seamEnd.x),
    Math.abs(seamStart.y - seamEnd.y),
  );

  // The same loop with the documented default object spelled out. Comparing the
  // two sampled tracks is what shows the omitted form is safe to rely on:
  // identical world transforms at the loop start, both passing quarters and the
  // opposite stance.
  const explicitTracks = new Map(nodes.map(id => [id, []]));
  for (const time of WALK_EXPLICIT_COMPARE_TIMES) {
    const answer = await session.ok("animator_sample", {
      clip: WALK_EXPLICIT_REQUEST.clip,
      skin: SKIN,
      time_s: time,
      nodes,
    });
    for (const entry of answer.body.sample.nodes) {
      explicitTracks.get(entry.id).push({
        time_s: time,
        x: entry.world.tx,
        y: entry.world.ty,
        rotation: entry.local.rotation_rad,
      });
    }
  }
  const pointAt = (store, id, time) =>
    store.get(id).find(point => Math.abs(point.time_s - time) < 1e-9);
  let phaseSamples = 0;
  let phaseMismatches = 0;
  for (const time of WALK_EXPLICIT_COMPARE_TIMES) {
    for (const id of nodes) {
      const omitted = pointAt(tracks, id, time);
      const explicit = pointAt(explicitTracks, id, time);
      if (!omitted || !explicit) continue;
      phaseSamples += 1;
      if (
        Math.abs(omitted.x - explicit.x) > 1e-6 ||
        Math.abs(omitted.y - explicit.y) > 1e-6 ||
        Math.abs(omitted.rotation - explicit.rotation) > 1e-6
      ) {
        phaseMismatches += 1;
      }
    }
  }
  const phaseExpected = nodes.length * WALK_EXPLICIT_COMPARE_TIMES.length;

  const verdict = ok => (ok ? "matches the request" : "differs from the request");
  const near = (actual, expected, slack) => Math.abs(actual - expected) <= slack;
  const readings = [
    {
      reading: "opposing arm frames",
      measured: `${opposing} of ${WALK_FRAME_TIMES.length}`,
      expected: "every frame",
      verdict: verdict(opposing === WALK_FRAME_TIMES.length),
    },
    {
      reading: "left arm swing rad",
      measured: Math.round(amplitude(leftArm) * 1000) / 1000,
      expected: WALK_REQUEST.arm_swing_rad,
      verdict: verdict(near(amplitude(leftArm), Math.abs(WALK_REQUEST.arm_swing_rad), 0.02)),
    },
    {
      reading: "right arm swing rad",
      measured: Math.round(amplitude(rightArm) * 1000) / 1000,
      expected: WALK_REQUEST.arm_swing_rad,
      verdict: verdict(near(amplitude(rightArm), Math.abs(WALK_REQUEST.arm_swing_rad), 0.02)),
    },
    {
      reading: "left foot lift units",
      measured: leftFoot.lift,
      expected: WALK_REQUEST.lift_units,
      verdict: verdict(near(leftFoot.lift, WALK_REQUEST.lift_units, WALK_REQUEST.lift_units * 0.05)),
    },
    {
      reading: "right foot lift units",
      measured: rightFoot.lift,
      expected: WALK_REQUEST.lift_units,
      verdict: verdict(near(rightFoot.lift, WALK_REQUEST.lift_units, WALK_REQUEST.lift_units * 0.05)),
    },
    {
      reading: "left planted drift units",
      measured: leftFoot.planted_drift,
      expected: "under 0.5",
      verdict: verdict(leftFoot.planted_drift < 0.5),
    },
    {
      reading: "right planted drift units",
      measured: rightFoot.planted_drift,
      expected: "under 0.5",
      verdict: verdict(rightFoot.planted_drift < 0.5),
    },
    {
      reading: "footfall separation s",
      measured: Math.round(contactSeparation * 1000) / 1000,
      expected: WALK_REQUEST.duration_s / 2,
      verdict: verdict(near(contactSeparation, WALK_REQUEST.duration_s / 2, 1 / WALK_FPS)),
    },
    {
      reading: "seam position gap units",
      measured: Math.round(seamGap * 1000) / 1000,
      expected: "under 0.5",
      verdict: verdict(seamGap < 0.5),
    },
    {
      reading: "omitted phases vs explicit defaults",
      measured: `${phaseSamples - phaseMismatches} of ${phaseSamples} node samples equal`,
      expected: `${phaseExpected} equal samples`,
      verdict: verdict(phaseMismatches === 0 && phaseSamples === phaseExpected),
    },
  ];
  return {
    clip: WALK_REQUEST.clip,
    fps: WALK_FPS,
    samples: WALK_FRAME_TIMES.length,
    cadence_s: 1 / WALK_FPS,
    duration_s: WALK_REQUEST.duration_s,
    contact_frames: { left: leftFoot.lowest_frame, right: rightFoot.lowest_frame },
    contact_separation_s: Math.round(contactSeparation * 1000) / 1000,
    arms: {
      opposing_frames: opposing,
      samples: WALK_FRAME_TIMES.length,
      left_amplitude: Math.round(amplitude(leftArm) * 1000) / 1000,
      right_amplitude: Math.round(amplitude(rightArm) * 1000) / 1000,
    },
    feet: { left: leftFoot, right: rightFoot },
    seam_position_gap: Math.round(seamGap * 1000) / 1000,
    phases: {
      omitted: "documented default leg 0.5, arm 0.5, torso 0.25",
      clips: [WALK_REQUEST.clip, WALK_EXPLICIT_REQUEST.clip],
      compare_times_s: [...WALK_EXPLICIT_COMPARE_TIMES],
      samples: phaseSamples,
      mismatches: phaseMismatches,
    },
    readings,
  };
}

/** One receipt page for the reviewer, written next to the sheets. */
async function writeReceipt({ scenes, saved, sheets, ledger, gaps, gait }) {
  const total = {
    tool_calls: ledger.filter(entry => entry.tool !== "server_spawn").length,
    text_bytes: ledger.reduce((sum, entry) => sum + entry.text_bytes, 0),
    image_bytes: ledger.reduce((sum, entry) => sum + entry.image_bytes, 0),
  };
  const rows = scenes
    .map(
      scene =>
        `| ${scene.scene} | ${scene.cold_start_ms} | ${scene.first_call_ms} | ` +
        `${scene.warm_calls} | ${scene.warm_median_ms} | ${scene.warm_max_ms} | ` +
        `${scene.tool_calls} | ${scene.text_bytes} | ${scene.image_bytes} |`,
    )
    .join("\n");
  const savedRows = saved
    .map(
      file =>
        `| \`${file.path}\` | ${file.bytes} | \`${file.sha256.slice(0, 16)}…\` | ` +
        `${file.clips.join(", ")} |`,
    )
    .join("\n");
  const sheetRows = sheets
    .map(
      sheet =>
        `| \`${sheet.file}\` | ${sheet.clip} | ${sheet.cells} | ` +
        `${sheet.image_bytes} | \`${sheet.sha256.slice(0, 16)}…\` |`,
    )
    .join("\n");
  const gapText = gaps.length === 0 ? "None." : gaps.map(gap => `- ${gap}`).join("\n");
  const page = `# Standalone MCP acceptance receipt

Generated by \`node --test animator/mcp/tests/acceptance-brief.mjs\`. Every number
below is measured in that run; nothing is estimated. Sheets and the saved
projects sit next to this file, so an independent reviewer reads one page.

## What the run did

One concrete brief on the humanoid reference rig: a snappy 1.15x tempo wave
(\`wave_brief\`), then a one-second generated walk loop with its \`phases\` object
omitted (\`walk_brief\`), so the generator's documented defaults of \`leg = 0.5\`,
\`arm = 0.5\` and \`torso = 0.25\` have to author the alternating paired walk. The
same request with those offsets spelled out is generated beside it as
\`walk_explicit\`, so the omit path and the explicit path are read on the same rig
in the same run. The repair scene uses the committed flawed motion-quality
fixture, whose \`sliding_plant\` clip carries one measured foot slide.

1. cold session: brief catalogue, a preview that writes nothing, the briefed
   clip, the default walk and its explicit-phase twin, the aggregated report and
   one atomic save;

## Cost, split

| Scene | cold start ms | first call ms | warm calls | warm median ms | warm max ms | tool calls | text bytes | image bytes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${rows}
| **total** | | | | | | ${total.tool_calls} | ${total.text_bytes} | ${total.image_bytes} |

Provider usage: not available. The run drives MCP tools only, starts no model or
paid API, so billed tokens are \`null\` rather than inferred from bytes.

## Saved projects

| File | Bytes | SHA-256 | Clips |
| --- | --- | --- | --- |
${savedRows}

## Sheets for the visual review

| File | Clip | Cells | Image bytes | SHA-256 |
| --- | --- | --- | --- | --- |
${sheetRows}

## Walk cycle read

The readings below come from \`animator_sample\` on the saved loop, sampled
every second frame of ${WALK_FPS} fps and refined around each foot's lowest
sample, then compared with the values the brief asked for. This is a
production reading, not an edit: the generator is untouched.

| Reading | Measured | Expected | Verdict |
| --- | --- | --- | --- |
${gait.readings.map(row => `| ${row.reading} | ${row.measured} | ${row.expected} | ${row.verdict} |`).join("\n")}

| Foot | Lowest frame | Lift units | Planted window s | Window samples | Ground speed units/s | Stride units | Planted drift units |
| --- | --- | --- | --- | --- | --- | --- | --- |
| left | ${gait.feet.left.lowest_frame} | ${gait.feet.left.lift} | ${gait.feet.left.contact_s} | ${gait.feet.left.stance_frames} | ${gait.feet.left.speed} | ${gait.feet.left.stride} | ${gait.feet.left.planted_drift} |
| right | ${gait.feet.right.lowest_frame} | ${gait.feet.right.lift} | ${gait.feet.right.contact_s} | ${gait.feet.right.stance_frames} | ${gait.feet.right.speed} | ${gait.feet.right.stride} | ${gait.feet.right.planted_drift} |

A foot is read as planted while it stays within a quarter of its measured lift
of the lowest sample, and a planted window that crosses the loop seam is
unwrapped into one window. Footfall frames are the frame of each foot's lowest
sampled world y; the separation is the shorter circular distance between them.
The ground speed is the rate the planted foot's world x moves at, taken the
other way, so \`x + speed * time\` is the ground it stands on; the stride is
that speed over the one-second loop.

## Omitted phases against the explicit object

\`${gait.phases.clips[0]}\` was generated with no \`phases\` field;
\`${gait.phases.clips[1]}\` repeats the same request with \`${gait.phases.omitted}\` spelled
out. The two clips are sampled at ${gait.phases.compare_times_s.join(", ")} s, which land on
both feet's lowest frames and on both arm extremes.

| Reading | Value |
| --- | --- |
| Node samples compared | ${gait.phases.samples} |
| Samples that differ | ${gait.phases.mismatches} |

The humanoid reference rig is 1 unit per pixel and its legs are fully extended
at rest, so the default stride sits at the two-link reach limit: the reach
clamp carries the ankle above the requested lift and holds the planted window
shorter than half a cycle. Values that differ from the request are reported
here rather than asserted away.

## Gaps

${gapText}
`;
  await writeFile(join(runRoot, "receipt.md"), page);
  await writeFile(
    join(runRoot, "measurements.json"),
    `${JSON.stringify(
      {
        format: 1,
        commit: process.env.AVENGINE_ANIMATOR_ACCEPTANCE_COMMIT ?? null,
        scenes,
        total,
        saved,
        sheets,
        gait,
        limits: LIMITS,
        provider: {
          available: false,
          billed_tokens: null,
          reason: "no model or paid API is called; provider usage is neither measured nor inferred",
        },
        gaps,
        ledger,
      },
      null,
      2,
    )}\n`,
  );
}

describe("standalone MCP acceptance: one brief, one repair, one saved file", { concurrency: false }, () => {
  const ledger = [];
  const gaps = [];
  const saved = [];
  const sheets = [];
  const scenes = [];
  let sidecar = null;
  let briefState = null;
  let repairState = null;
  let gaitState = null;

  test("a cold session authors the brief, generates the loop, reads diagnostics and saves", async () => {
    await rm(projectRoot, { recursive: true, force: true });
    await rm(sheetRoot, { recursive: true, force: true });
    await mkdir(join(projectRoot, briefProject), { recursive: true });
    await mkdir(sheetRoot, { recursive: true });
    const discovered = await resolveSidecar();
    if (discovered.ok) sidecar = discovered.binary;
    else gaps.push(`native storyboard skipped: ${discovered.message}`);

    const session = await openSession("brief", acceptanceEnv(sidecar));
    try {
      await session.ok("animator_open", { content: HUMAN });

      const catalogue = await session.ok("animator_motion", { operation: "catalogue" });
      const template = catalogue.body.templates.find(entry => entry.id === WAVE_BRIEF.template);
      assert.ok(template, `${WAVE_BRIEF.template} is a known template`);
      assert.equal(template.supported, true, JSON.stringify(template.requires));
      assert.deepEqual(catalogue.body.rig.missing, [], "the reference rig maps every role");

      const preview = await session.ok("animator_motion", {
        operation: "preview",
        template: WAVE_BRIEF.template,
        controls: WAVE_BRIEF.controls,
      });
      assert.equal(preview.body.revision, 0, "a preview writes nothing");
      assert.ok(preview.body.key_count > 0);
      assert.ok(preview.body.key_times.length > 1);

      const briefed = await session.ok("animator_motion", {
        operation: "apply",
        base_revision: 0,
        template: WAVE_BRIEF.template,
        controls: WAVE_BRIEF.controls,
      });
      assert.equal(briefed.body.revision, 1);
      assert.equal(briefed.body.clip, WAVE_BRIEF.controls.clip);
      assert.equal(briefed.body.track_count, 6);

      const generated = await session.ok("animator_generate", {
        base_revision: 1,
        kind: "walk_cycle",
        request: WALK_REQUEST,
      });
      assert.equal(generated.body.revision, 2);
      assert.equal(generated.body.clip, WALK_REQUEST.clip);
      assert.equal(generated.body.looping, true);
      assert.equal(generated.body.track_count, 9);
      assert.deepEqual(
        generated.body.feedback,
        [],
        "the generator authored the request without a compatibility note",
      );
      assert.deepEqual(
        [...generated.body.node_ids].sort(),
        [
          "thigh_l",
          "thigh_r",
          "shin_l",
          "shin_r",
          "foot_l",
          "foot_r",
          "upper_arm_l",
          "upper_arm_r",
          "chest",
        ].sort(),
        "the composed planted walk authored every bound limb",
      );

      // The same loop with the documented default object spelled out. Both clips
      // are saved, so the reopen scene reads the omitted walk against the
      // explicit one on the same rig.
      const explicit = await session.ok("animator_generate", {
        base_revision: 2,
        kind: "walk_cycle",
        request: WALK_EXPLICIT_REQUEST,
      });
      assert.equal(explicit.body.revision, 3);
      assert.equal(explicit.body.clip, WALK_EXPLICIT_REQUEST.clip);
      assert.equal(explicit.body.looping, true);
      assert.equal(
        explicit.body.track_count,
        generated.body.track_count,
        "the explicit phases authored the same tracks as the default",
      );
      assert.deepEqual(
        explicit.body.node_ids,
        generated.body.node_ids,
        "the explicit phases bound the same nodes as the default",
      );
      assert.deepEqual(explicit.body.feedback, [], "no compatibility note");

      const report = await session.ok("animator_analyze", {
        mode: "report",
        clip: WALK_REQUEST.clip,
        skin: SKIN,
        sample_count: 33,
        thresholds: WALK_THRESHOLDS,
      });
      const measured = report.body.report;
      assert.equal(measured.sample_count, 33);
      assert.ok(measured.checks.length >= 5, "the report names the checks it ran");
      assert.ok(
        measured.checks.some(check => check.availability.state === "measured"),
        "at least one check measured the generated loop",
      );
      assert.ok(measured.findings.length <= 33, `bounded: ${measured.findings.length} findings`);
      assert.ok(report.textBytes < 20_000, `report reply is ${report.textBytes} B`);

      const save = await session.ok("animator_project", {
        operation: "save",
        path: BRIEF_FILE,
        base_revision: 3,
        create: true,
        format: "ron",
      });
      assert.equal(save.body.revision, 3);
      assert.ok(save.body.bytes > 0);
      assert.match(save.body.sha256, /^[0-9a-f]{64}$/);
      briefState = {
        bytes: save.body.bytes,
        sha256: save.body.sha256,
        clips: [WAVE_BRIEF.controls.clip, WALK_REQUEST.clip, WALK_EXPLICIT_REQUEST.clip],
        report_bytes: report.textBytes,
      };
      saved.push({
        path: BRIEF_FILE,
        bytes: save.body.bytes,
        sha256: save.body.sha256,
        clips: briefState.clips,
      });
    } finally {
      await session.close();
      ledger.push(session.spawn, ...session.calls);
      scenes.push(summarize("brief", session.spawn, session.calls));
    }
  });

  test("a cold reopen returns the saved file and renders two native storyboards", async () => {
    assert.ok(briefState, "the brief scene saved a project");
    const session = await openSession("reopen", acceptanceEnv(sidecar));
    try {
      const opened = await session.ok("animator_project", {
        operation: "open",
        path: BRIEF_FILE,
      });
      assert.equal(opened.body.revision, 0);
      assert.equal(opened.body.sha256, briefState.sha256, "the file on disk is the saved one");
      assert.equal(opened.body.bytes, briefState.bytes);
      assert.deepEqual(
        opened.body.summary.clip_ids,
        briefState.clips,
        "the saved clips are the authored ones",
      );

      const snapshot = await session.snapshot();
      assert.equal(snapshot.document.name, "Humanoid Reference Rig");

      // The walk is read back frame by frame before the sheet is planned, so
      // the storyboard and the receipt describe the clip that was saved rather
      // than the request that produced it.
      gaitState = await measureWalk(session);
      assert.equal(gaitState.samples, WALK_FRAME_TIMES.length);
      assert.ok(gaitState.arms.opposing_frames > 0, "the arms swing against each other");
      assert.equal(
        gaitState.phases.mismatches,
        0,
        "the omitted phases authored the same walk as the explicit object",
      );
      for (const foot of [gaitState.feet.left, gaitState.feet.right]) {
        assert.ok(foot.lift > 0, "each foot leaves the ground");
        assert.ok(foot.stance_frames >= 2, `the planted window holds ${foot.stance_frames} samples`);
        assert.ok(foot.contact_s > 0, "the planted window has a measurable length");
        assert.ok(foot.stride > 0, "the stance foot travels with the cycle");
      }

      const planned = [
        {
          clip: WALK_REQUEST.clip,
          mode: "times",
          times_s: WALK_STORYBOARD_TIMES,
          layout: { columns: WALK_STORYBOARD_TIMES.length },
          file: "walk-brief-sheet.png",
        },
        { clip: WAVE_BRIEF.controls.clip, mode: "times", file: "wave-brief-sheet.png" },
      ];
      if (sidecar === null) {
        gaps.push("native storyboard not rendered: no native preview sidecar was discovered");
        return;
      }
      for (const plan of planned) {
        const answer = await session.ok("animator_storyboard", {
          project: briefProject,
          clip: plan.clip,
          ...(plan.times_s ? { times_s: plan.times_s } : { sample_count: 4 }),
          ...(plan.layout ? { layout: plan.layout } : {}),
          mode: plan.mode,
          image_budget: IMAGE_BUDGET,
        });
        const expectedCells = plan.times_s?.length ?? 4;
        assert.equal(answer.body.clip, plan.clip);
        assert.equal(answer.body.frames.length, expectedCells);
        if (plan.times_s) {
          const measured = answer.body.frames.map(frame => frame.time_s).sort((a, b) => a - b);
          const requested = [...plan.times_s].sort((a, b) => a - b);
          assert.equal(measured.length, requested.length);
          requested.forEach((time, index) =>
            assert.ok(
              Math.abs(measured[index] - time) <= 0.001,
              `the sheet sampled ${measured[index]}s for the requested ${time}s`,
            ),
          );
        }
        assert.ok(answer.body.image.bytes <= IMAGE_BUDGET.max_bytes);
        assert.equal(answer.body.image.local_only, true);
        assert.ok(answer.body.layout.pixels <= IMAGE_BUDGET.max_pixels);
        const sheet = sheetOf(answer);
        const hashes = new Set(sheet.cellHashes.map(cell => cell.hash));
        // A looping clip plans its seam, so the first and closing cell can hold
        // the same pose, and a brief with a hold can repeat a pose too.
        // Distinctness is therefore bounded, not one cell per capture.
        const minimumDistinct = plan.times_s
          ? expectedCells - 1
          : Math.min(3, expectedCells);
        assert.ok(
          hashes.size >= minimumDistinct,
          `${plan.clip}: ${hashes.size} of ${expectedCells} cells carry different pixels`
        );
        assert.ok(
          sheet.cellHashes.slice(0, expectedCells).every(cell => cell.paint.coverage > 0),
          "every cell carries drawn rig pixels",
        );
        assert.equal(
          sheet.labels.length,
          expectedCells,
          `the sheet carries ${expectedCells} readable labels`,
        );
        assert.match(sheet.labels[0][0], /^#\d+/, `a painted frame number: ${sheet.labels[0][0]}`);
        const file = `sheets/${plan.file}`;
        await writeFile(join(runRoot, file), sheet.buffer);
        await writeFile(
          join(sheetRoot, plan.file.replace(/\.png$/, ".frames.json")),
          `${JSON.stringify(
            {
              clip: answer.body.clip,
              revision: answer.body.revision,
              handle: answer.body.handle,
              layout: answer.body.layout,
              frames: answer.body.frames.map(frame => ({
                frame: frame.frame,
                time_s: frame.time_s,
                label_chip: frame.label_chip,
                cell: frame.cell,
              })),
              labels: sheet.labels,
            },
            null,
            2,
          )}\n`,
        );
        sheets.push({
          file,
          clip: plan.clip,
          cells: answer.body.frames.length,
          image_bytes: answer.imageBytes,
          sha256: createHash("sha256").update(sheet.buffer).digest("hex"),
        });
      }
    } finally {
      await session.close();
      ledger.push(session.spawn, ...session.calls);
      scenes.push(summarize("reopen", session.spawn, session.calls));
    }
  });

  test("a cold repair fixes the measured slide, refuses a locked clip and undoes cleanly", async () => {
    await mkdir(join(projectRoot, repairProject), { recursive: true });
    const repairArgs = (extra = {}) => ({
      commands: [DRIFT_COMMAND],
      motion_repair: {
        sample_count: 65,
        thresholds: PLANT_THRESHOLDS,
        contact_windows: PLANT_WINDOWS,
        report: { frame_rate: 24 },
        ...extra,
      },
    });
    const session = await openSession("repair", acceptanceEnv(sidecar));
    try {
      await session.ok("animator_open", { content: FLAWED });
      const original = await session.snapshot();

      const before = await session.ok("animator_analyze", {
        mode: "report",
        clip: "sliding_plant",
        skin: BENCH_SKIN,
        sample_count: 65,
        thresholds: PLANT_THRESHOLDS,
        contact_windows: PLANT_WINDOWS,
      });
      const defects = before.body.report.findings.filter(
        finding => finding.check === "support" && finding.kind === "foot_slide",
      );
      assert.equal(defects.length, 1, "the fixture carries one measured foot slide");
      assert.equal(defects[0].severity, "error");

      const repaired = await session.ok("animator_apply", {
        base_revision: 0,
        ...repairArgs(),
      });
      assert.equal(repaired.body.revision, 1);
      assert.equal(repaired.body.repair.accepted, 1);
      assert.equal(repaired.body.repair.rejected, 0);
      const [step] = repaired.body.repair.steps;
      assert.equal(step.verdict, "improved");
      assert.equal(step.before.errors, 1);
      assert.equal(step.after.errors, 0);
      const repairedDocument = await session.snapshot();

      const locked = await session.ok("animator_apply", {
        base_revision: 1,
        command: { type: "set_locked_bones", nodes: ["tip"] },
      });
      assert.equal(locked.body.revision, 2);

      const refusal = await session.refused(
        "animator_apply",
        { base_revision: 2, ...repairArgs() },
        "locked",
      );
      assert.equal(refusal.body.revision, 2, "a refusal keeps the revision");
      assert.equal(
        refusal.body.error.protected[0].node,
        "tip",
        "the refusal names the protected node",
      );
      assert.deepEqual(
        (await session.snapshot()).document.locked_bones,
        ["tip"],
        "the refusal left the document as it was",
      );

      const undoLock = await session.ok("animator_undo", { base_revision: 2 });
      assert.equal(undoLock.body.revision, 3);
      const afterLockUndo = await session.snapshot();
      assert.deepEqual(afterLockUndo.document, repairedDocument.document);
      assert.deepEqual(afterLockUndo.document.locked_bones ?? [], []);

      const undoRepair = await session.ok("animator_undo", { base_revision: 3 });
      assert.equal(undoRepair.body.revision, 4);
      assert.deepEqual(
        (await session.snapshot()).document,
        original.document,
        "one more undo restores the authored document exactly",
      );

      const reapplied = await session.ok("animator_apply", {
        base_revision: 4,
        ...repairArgs(),
      });
      assert.equal(reapplied.body.revision, 5);

      const save = await session.ok("animator_project", {
        operation: "save",
        path: REPAIR_FILE,
        base_revision: 5,
        create: true,
        format: "ron",
      });
      assert.ok(save.body.bytes > 0);
      repairState = { bytes: save.body.bytes, sha256: save.body.sha256 };
      saved.push({
        path: REPAIR_FILE,
        bytes: save.body.bytes,
        sha256: save.body.sha256,
        clips: ["sliding_plant", "broken_loop", "limb_collapse"],
      });
    } finally {
      await session.close();
      ledger.push(session.spawn, ...session.calls);
      scenes.push(summarize("repair", session.spawn, session.calls));
    }
  });

  test("a cold reopen of the repaired file keeps its bytes and reports no foot slide", async () => {
    assert.ok(repairState, "the repair scene saved a project");
    const session = await openSession("repair_reopen", acceptanceEnv(sidecar));
    try {
      const opened = await session.ok("animator_project", {
        operation: "open",
        path: REPAIR_FILE,
      });
      assert.equal(opened.body.sha256, repairState.sha256);
      assert.equal(opened.body.bytes, repairState.bytes);

      const after = await session.ok("animator_analyze", {
        mode: "report",
        clip: "sliding_plant",
        skin: BENCH_SKIN,
        sample_count: 65,
        thresholds: PLANT_THRESHOLDS,
        contact_windows: PLANT_WINDOWS,
      });
      const slides = after.body.report.findings.filter(
        finding => finding.kind === "foot_slide" && finding.severity === "error",
      );
      assert.equal(slides.length, 0, "the saved repair removed the measured slide");
      const context = await session.ok("animator_project", { operation: "context" });
      assert.equal(context.body.dirty, false);
      assert.equal(context.body.loaded, true);
      assert.equal(context.body.saved_revision, 0);
    } finally {
      await session.close();
      ledger.push(session.spawn, ...session.calls);
      scenes.push(summarize("repair_reopen", session.spawn, session.calls));
    }
  });

  test("the run stays inside its measured cost ceilings and writes the receipt", async () => {
    assert.equal(scenes.length, 4, "every scene reported its measurements");
    assert.ok(gaitState, "the reopen scene read the saved walk back");
    const totals = {
      tool_calls: ledger.filter(entry => entry.tool !== "server_spawn").length,
      text_bytes: ledger.reduce((sum, entry) => sum + entry.text_bytes, 0),
      image_bytes: ledger.reduce((sum, entry) => sum + entry.image_bytes, 0),
    };
    assert.ok(totals.tool_calls <= LIMITS.tool_calls, `${totals.tool_calls} tool calls`);
    assert.ok(totals.text_bytes <= LIMITS.text_bytes, `${totals.text_bytes} text bytes`);
    assert.ok(totals.image_bytes <= LIMITS.image_bytes, `${totals.image_bytes} image bytes`);
    for (const scene of scenes) {
      assert.ok(
        scene.cold_start_ms <= LIMITS.cold_start_ms,
        `${scene.scene} cold start ${scene.cold_start_ms} ms`,
      );
      assert.ok(
        scene.first_call_ms <= LIMITS.first_call_ms,
        `${scene.scene} first call ${scene.first_call_ms} ms`,
      );
      assert.ok(
        scene.warm_max_ms <= LIMITS.warm_call_ms,
        `${scene.scene} slowest warm call ${scene.warm_max_ms} ms`,
      );
    }
    if (gaps.length > 0) for (const gap of gaps) test.diagnostic?.(gap);
    for (const row of gaitState.readings) {
      test.diagnostic?.(`walk read: ${row.reading} ${row.measured} (expected ${row.expected})`);
    }
    await writeReceipt({ scenes, saved, sheets, ledger, gaps, gait: gaitState });
    const receipt = await readFile(join(runRoot, "receipt.md"), "utf8");
    assert.match(receipt, /Provider usage: not available/);
    assert.match(receipt, /cold start ms/);
  });
});
