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
// with a half-cycle arm offset and a quarter-cycle torso bob on the humanoid
// reference rig. The repair scene uses the committed flawed motion-quality
// fixture, whose `sliding_plant` clip carries one measured foot slide.
//
// Covered, in order, across four server processes:
//
//   1. cold run: parametric brief discovery, a preview that writes nothing, the
//      briefed wave clip, a generated walk clip, the aggregated report and one
//      atomic project save;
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

/** The generated loop the brief continues into: one second, offset torso bob. */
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
  phases: {
    leg_phase_offset_cycles: 0.0,
    arm_phase_offset_cycles: 0.5,
    torso_phase_offset_cycles: 0.25,
  },
});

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
  tool_calls: 60,
  text_bytes: 400_000,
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

/** One receipt page for the reviewer, written next to the sheets. */
async function writeReceipt({ scenes, saved, sheets, ledger, gaps }) {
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
(\`wave_brief\`), then a one-second generated walk loop with a half-cycle arm
offset and a quarter-cycle torso bob (\`walk_brief\`). The repair scene uses the
committed flawed motion-quality fixture, whose \`sliding_plant\` clip carries one
measured foot slide.

1. cold session: brief catalogue, a preview that writes nothing, the briefed
   clip, the generated loop, the aggregated report and one atomic save;
2. cold reopen: the saved bytes and SHA-256 return, the clips are the authored
   ones, and two native storyboards render the sheets below;
3. cold repair: the measured defect, one bounded scoped repair, a bone lock that
   refuses the same repair, two undos that restore the repaired and then the
   original document exactly, and one save;
4. cold reopen of the repaired file: the saved bytes match and the reported foot
   slide is gone.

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
        base_revision: 2,
        create: true,
        format: "ron",
      });
      assert.equal(save.body.revision, 2);
      assert.ok(save.body.bytes > 0);
      assert.match(save.body.sha256, /^[0-9a-f]{64}$/);
      briefState = {
        bytes: save.body.bytes,
        sha256: save.body.sha256,
        clips: [WAVE_BRIEF.controls.clip, WALK_REQUEST.clip],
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

      const planned = [
        { clip: WALK_REQUEST.clip, mode: "representative", file: "walk-brief-sheet.png" },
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
          sample_count: 4,
          mode: plan.mode,
          image_budget: IMAGE_BUDGET,
        });
        assert.equal(answer.body.clip, plan.clip);
        assert.equal(answer.body.frames.length, 4);
        assert.ok(answer.body.image.bytes <= IMAGE_BUDGET.max_bytes);
        assert.equal(answer.body.image.local_only, true);
        assert.ok(answer.body.layout.pixels <= IMAGE_BUDGET.max_pixels);
        const sheet = sheetOf(answer);
        const hashes = new Set(sheet.cellHashes.map(cell => cell.hash));
        // A looping clip plans its seam, so frame 0 and the closing frame can
        // hold the same pose, and a brief with a hold can sample two equivalent
        // times. Distinctness is therefore bounded, not four-of-four.
        assert.ok(
          hashes.size >= 3,
          `${plan.clip}: ${hashes.size} of 4 cells carry different pixels`
        );
        assert.ok(
          sheet.cellHashes.every(cell => cell.paint.coverage > 0),
          "every cell carries drawn rig pixels",
        );
        assert.equal(sheet.labels.length, 4, "the sheet carries four readable labels");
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
    await writeReceipt({ scenes, saved, sheets, ledger, gaps });
    const receipt = await readFile(join(runRoot, "receipt.md"), "utf8");
    assert.match(receipt, /Provider usage: not available/);
    assert.match(receipt, /cold start ms/);
  });
});
