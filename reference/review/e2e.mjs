// End-to-end independent visual review over real renders.
//
// The measured review under `workflow.mjs` reads text only; this driver closes
// the loop by actually rendering the sheet it plans, copying a detail from that
// same capture, and comparing the before/after clips at matching times. It runs
// on the standalone MCP tool layer the server composes — `composeScope` for the
// bounded repair, `composeNativePreview` for the Rust sidecar, then the
// storyboard and comparison planners — so nothing here reimplements a tool.
//
// The scratch animation is one committed document opened into a private
// session and then authored in that session only: `sliding_plant` is duplicated
// so one half can be repaired while the original stays as the "before" side,
// and both halves get the same authored 0.08 s arm accent. The deliberate issue
// (the planted foot slide) stays an unaccepted defect, while the accent is
// declared intentional through the report's own `exceptions`, which is what
// keeps a stylization out of the repair's counts instead of repairing it away.
//
// Artifacts land under `runs/visual-review/e2e/`:
//
//   sheet.png        the sheet planned from the review triage, really rendered
//   detail.png       an onion detail copied from that capture, no second render
//   compare.png      "before" and the accepted repair at matching times
//   scratch/         the base document and the mutations applied in session
//   receipt.md       the compact page a reviewer (Astra) reads
//   receipt.json     the same numbers, machine-readable
//   filenames.txt    only the PNG file names, for a vision-only reader (SAIL)
//
//   node --test reference/review-e2e.test.mjs
//
// The sidecar is not built here; without it the check reports that gap.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { decodePng } from "../../animator/mcp/image-labels.mjs";
import { composeComparison } from "../../animator/mcp/comparison.mjs";
import { composeNativePreview } from "../../animator/mcp/native-preview.mjs";
import { composeScope } from "../../animator/mcp/scope.mjs";
import { composeTargets } from "../../animator/mcp/server.mjs";
import { composeStoryboard, STORYBOARD_TOOL } from "../../animator/mcp/storyboard.mjs";
import { createStandalone } from "../../animator/mcp/standalone.mjs";

import { compareProposals, planReview, recordDecisions, renderEvidence, triageFindings } from "./workflow.mjs";

/** The scratch clip that receives the deliberate issue and the accent. */
export const SCRATCH_CLIP = "sliding_plant";
/** Its repaired duplicate, compared against the untouched original. */
export const SCRATCH_FIXED_CLIP = "sliding_plant_fix";
/** The skin both scratch clips draw with. */
export const SCRATCH_SKIN = "bench";
/** The node the planted contact is measured on. */
export const CONTACT_NODE = "tip";
/** The node the authored accent rotates. */
export const ACCENT_NODE = "arm";
/** The contact window the deliberate foot slide is measured in. */
export const CONTACT_WINDOW = Object.freeze({
  node: CONTACT_NODE,
  start_s: 0.3,
  end_s: 0.9,
  max_slide_units: 1,
});
/** The report profile the review judges against, named on the receipt. */
export const REPORT_THRESHOLDS = Object.freeze({
  joint_break_units: 0.5,
  loop_gap_units: 0.5,
  loop_velocity_units_per_s: 1,
  speed_units_per_s: 100,
  rotation_rad_per_s: 5,
  jerk_units_per_s3: 20000,
});
/** The authored accent: a 0.08 s arm rotation the clip exists for. */
export const ACCENT_KEYS = Object.freeze([
  Object.freeze({ time_s: 0, value: 0 }),
  Object.freeze({ time_s: 0.08, value: 1.2 }),
]);
/** The exception that declares the accent intentional, in the report's words. */
export const ACCENT_EXCEPTION = Object.freeze({
  check: "smoothness",
  node: ACCENT_NODE,
  from_s: 0,
  to_s: 0.12,
  reason: "authored 0.08 s arm accent",
  stylization: true,
});
/** The accepted repair step: measured drift correction over the plant window. */
export const DRIFT_STEP = Object.freeze({
  type: "correct_contact_drift",
  clip: SCRATCH_FIXED_CLIP,
  skin: SCRATCH_SKIN,
  node: CONTACT_NODE,
  start_s: CONTACT_WINDOW.start_s,
  end_s: CONTACT_WINDOW.end_s,
});
/** The rollback checkpoint name used by the restore-after-repair run. */
export const ROLLBACK_CHECKPOINT = "review-scratch";
/** A candidate without measurable improvement, so the rollback run has a
 * rejection stop: the step is undone inside the call and the checkpoint comes
 * back for the whole document. */
export const REJECTION_STEP = Object.freeze({
  type: "simplify_clip_motion",
  clip: "broken_loop",
  tolerance: 0.001,
});
/** Sheet layout for the one rendered storyboard. */
export const SHEET_LAYOUT = Object.freeze({ cell_width: 192, cell_height: 192 });

/** Fixed sample count and budgets keep the run deterministic and small. */
export const E2E_LIMITS = Object.freeze({
  sample_count: 65,
  review_cells: 4,
  detail_cell: 0,
  compare_columns: 4,
  image_budget: Object.freeze({ max_pixels: 400_000, max_bytes: 300_000 }),
});

const bodyOf = (result) => JSON.parse(result.content[0].text);
const envelopeOf = (result) => {
  const body = result?.content?.[0]?.text === undefined ? null : bodyOf(result);
  if (result?.isError === true || body?.ok !== true) {
    throw new Error(`tool refused: ${result?.content?.[0]?.text ?? "no text"}`);
  }
  return body;
};
const imageOf = (result) => {
  const image = result.content.find((item) => item?.type === "image");
  if (!image) throw new Error("the tool returned no image");
  return image;
};
const bytesOf = (result) => Buffer.byteLength(result.content[0].text, "utf8");
const round = (value) => Number(Number(value).toFixed(3));

/**
 * Compose the standalone tool stack exactly as the MCP server does.
 *
 * The order matters: scope owns the bounded repair, targets sit above it, the
 * native preview renders the private document, and the storyboard and
 * comparison planners ride on that preview owner.
 *
 * @param {{sidecar: string, projectRoot: string}} options Host configuration.
 * @returns {Promise<{call: Function, close: Function}>} Composed tool surface.
 */
export async function composeReviewSurface({ sidecar, projectRoot }) {
  const store = await createStandalone();
  let owner = composeScope(store, { mode: "standalone", env: {} });
  owner = composeTargets(owner);
  owner = composeNativePreview(owner, {
    mode: "standalone",
    env: {
      AVENGINE_ANIMATOR_NATIVE_PREVIEW: sidecar,
      AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: projectRoot,
    },
  });
  owner = composeStoryboard(owner, { mode: "standalone" });
  owner = composeComparison(owner, { mode: "standalone" });
  return {
    call: (name, args) => owner.call(name, args),
    close: async () => {
      // The composed close forwards down to the private store, so closing it
      // again would free the WebAssembly store twice.
      await owner.close?.();
    },
  };
}

/** The scratch-authoring key writes: the same accent in both halves. */
export function accentCommands() {
  const commands = [];
  for (const clip of [SCRATCH_CLIP, SCRATCH_FIXED_CLIP]) {
    for (const key of ACCENT_KEYS) {
      commands.push({
        type: "set_keyframe",
        clip,
        node: ACCENT_NODE,
        channel: "rotation",
        time_s: key.time_s,
        value: key.value,
        interpolation: { mode: "linear" },
      });
    }
  }
  return commands;
}

/** The duplicate patch that keeps one untouched "before" side. */
export function scratchPatch() {
  return [
    {
      op: "duplicate",
      kind: "clip",
      id: SCRATCH_CLIP,
      newId: SCRATCH_FIXED_CLIP,
      name: "Sliding Plant Fixed",
    },
  ];
}

/**
 * The report request the review reads first.
 *
 * The declared exception travels with every read, including the reads the
 * bounded repair performs, so the accepted accent can never be counted as a
 * defect or repaired away.
 */
export function reportArgs(clip) {
  return {
    clip,
    skin: SCRATCH_SKIN,
    sample_count: E2E_LIMITS.sample_count,
    mode: "report",
    thresholds: REPORT_THRESHOLDS,
    contact_windows: [CONTACT_WINDOW],
    report: { frame_rate: 24, exceptions: [ACCENT_EXCEPTION] },
  };
}

/**
 * Times a comparison needs to show both review lenses.
 *
 * The sheet's own times answer the accent question, but the accepted repair
 * changes the plant window, so the comparison must reach it too. The accent
 * time, both window ends and the defect time are therefore chosen first and the
 * sheet's times fill the remaining columns, which keeps the review from
 * comparing two identical frames.
 */
export function comparisonTimes({ triage, times }) {
  const picked = [];
  const push = (value) => {
    const time = round(value);
    if (!Number.isFinite(time) || picked.includes(time)) return;
    if (picked.length >= E2E_LIMITS.compare_columns) return;
    picked.push(time);
  };
  triage.ambiguous
    .filter((entry) => entry.intentional === true)
    .slice(0, 1)
    .forEach((entry) => push(entry.time_s));
  push(CONTACT_WINDOW.start_s);
  push(CONTACT_WINDOW.end_s);
  triage.defects.forEach((entry) => push(entry.time_s));
  [...times].sort((left, right) => left - right).forEach(push);
  return picked.sort((left, right) => left - right);
}

/** Measured PNG shape, so a receipt can state what was really decoded. */
export function pngShape(base64) {
  const png = decodePng(Buffer.from(base64, "base64"));
  return { width: png.width, height: png.height, decoded_bytes: png.pixels.length };
}

/** The compact page a reviewer reads: measurements first, then the renders. */
export function renderReceipt(receipt) {
  const lines = [];
  lines.push(`# Visual review receipt: ${receipt.clip}`, "");
  lines.push(
    `- verdict: ${receipt.verdict}; ${receipt.findings.total} findings, ` +
      `${receipt.findings.defects} defect, ${receipt.findings.ambiguous} ambiguous, ` +
      `${receipt.findings.intentional} intentional`,
  );
  lines.push(`- scratch: ${receipt.scratch}; revision ${receipt.revisions.scratch} before the repair`);
  lines.push(`- profile: ${receipt.profile}`);
  lines.push("");
  lines.push("## Renders", "");
  for (const file of receipt.files.pngs) {
    const shape = receipt.renders[file];
    lines.push(`- ${file}: ${shape.width}x${shape.height}, ${shape.bytes} B`);
  }
  lines.push("");
  lines.push("## Sheet", "");
  lines.push(`- planned: ${receipt.sheet.planned.join(", ") || "none"} s`);
  lines.push(
    `- rendered: ${receipt.sheet.times.join(", ")} s at ${receipt.sheet.cell_px}px cells ` +
      `(${receipt.sheet.sampling} sampling, ${receipt.sheet.range.start_s}..${receipt.sheet.range.end_s} s)`,
  );
  lines.push(`- handle: ${receipt.sheet.handle}`);
  lines.push(`- detail: onion cell ${receipt.sheet.detail_cell}, ${receipt.sheet.ghost_count} ghosts, reused capture`);
  lines.push("");
  lines.push("## Accent", "");
  lines.push(`- authored: ${receipt.accent.authored}`);
  lines.push(`- declared: ${receipt.accent.exception}`);
  lines.push(`- measured: ${receipt.accent.measured}`);
  lines.push("");
  lines.push("## Repair", "");
  for (const step of receipt.repair.steps) {
    lines.push(`- ${step.type} on ${step.clip}: ${step.verdict}, ${step.reason}`);
  }
  lines.push(
    `- stop: ${receipt.repair.stop}; accepted ${receipt.repair.accepted}, ` +
      `rejected ${receipt.repair.rejected}, exceptions ${receipt.repair.exception_count}`,
  );
  lines.push(`- rollback: ${receipt.rollback}`);
  lines.push("");
  lines.push("## Comparison", "");
  lines.push(`- sides: ${receipt.comparison.sides}`);
  lines.push(`- times: ${receipt.comparison.times.join(", ")} s`);
  lines.push(`- changed: ${receipt.comparison.changed}`);
  lines.push("");
  lines.push("## Decisions", "");
  for (const line of receipt.decisions) lines.push(`- ${line}`);
  lines.push("");
  lines.push("## Files", "");
  lines.push(`- pngs: ${receipt.files.pngs.join(", ")}`);
  lines.push(`- page: ${receipt.files.page}, data: ${receipt.files.data}, names: ${receipt.files.names_only}`);
  lines.push(`- scratch: ${receipt.files.scratch}`);
  lines.push("");
  lines.push("## Reproduce", "");
  for (const command of receipt.commands) lines.push(`- \`${command}\``);
  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * Run the whole review once and return the measured result.
 *
 * The caller owns artifact writing, so the same function backs both the
 * reproducible command and the check.
 *
 * @param {{root: string, sidecar: string, fixture: string, log?: Function}} options
 *   Repository root, built sidecar path, the committed fixture to scratch from.
 * @returns {Promise<{receipt: object, pngs: object, scratch: object}>} Measured result.
 */
/**
 * Write the run's artifacts under one directory.
 *
 * The PNGs are the renders themselves, the receipt and its JSON are the text a
 * reviewer reads first, and `filenames.txt` names only the images so a
 * vision-only reader can be pointed at them without the surrounding page.
 *
 * @param {{outDir: string, result: object}} request Run output and target dir.
 * @returns {Promise<string[]>} Absolute paths written, in order.
 */
export async function writeArtifacts({ outDir, result }) {
  const scratchDir = join(outDir, "scratch");
  await mkdir(scratchDir, { recursive: true });
  const written = [];
  for (const [name, bytes] of Object.entries(result.pngs)) {
    const path = join(outDir, name);
    await writeFile(path, bytes);
    written.push(path);
  }
  const page = renderReceipt(result.receipt);
  await writeFile(join(outDir, "receipt.md"), page, "utf8");
  await writeFile(
    join(outDir, "receipt.json"),
    `${JSON.stringify(result.receipt, null, 2)}\n`,
    "utf8",
  );
  await writeFile(
    join(outDir, "filenames.txt"),
    `${result.receipt.files.pngs.join("\n")}\n`,
    "utf8",
  );
  await writeFile(join(scratchDir, "animator.ron"), result.scratch.base, "utf8");
  await writeFile(
    join(scratchDir, "mutations.json"),
    `${JSON.stringify(result.scratch.mutations, null, 2)}\n`,
    "utf8",
  );
  written.push(
    join(outDir, "receipt.md"),
    join(outDir, "receipt.json"),
    join(outDir, "filenames.txt"),
    join(scratchDir, "animator.ron"),
    join(scratchDir, "mutations.json"),
  );
  return written;
}

export async function runReviewE2E({ root, sidecar, fixture, log = () => {} }) {
  const projectRoot = join(root, "reference");
  const base = await readFile(fixture, "utf8");
  const surface = await composeReviewSurface({ sidecar, projectRoot });
  try {
    // 1. Scratch animation: duplicate the issue clip, then author the accent in
    //    both halves so the comparison isolates the repair, not the accent.
    envelopeOf(await surface.call("animator_open", { content: base }));
    const duplicated = envelopeOf(
      await surface.call("animator_patch", { base_revision: 0, operations: scratchPatch() }),
    );
    const authored = envelopeOf(
      await surface.call("animator_apply", {
        base_revision: duplicated.revision,
        commands: accentCommands(),
      }),
    );
    const scratch = envelopeOf(await surface.call("animator_inspect", { mode: "snapshot" }));
    const scratchRevision = authored.revision;
    log(`scratch: revision ${scratchRevision}, accent ${ACCENT_NODE} with ${ACCENT_KEYS.length} keys`);

    // 2. Metrics first: the aggregated report with the accent declared
    //    intentional. Nothing has been rendered at this point.
    const analyzed = await surface.call("animator_analyze", reportArgs(SCRATCH_FIXED_CLIP));
    const reportBytes = bytesOf(analyzed);
    const report = envelopeOf(analyzed).report;
    const triage = triageFindings({
      findings: report.findings,
      duration_s: report.duration_s,
      sample_dt_s: report.sample_dt_s,
    });
    if (triage.counts.defects === 0) throw new Error("the scratch defect was not measured");
    if (triage.counts.intentional === 0) throw new Error("the authored accent was not declared intentional");
    log(
      `metrics: ${triage.counts.total} findings, ${triage.counts.defects} defect, ` +
        `${triage.counts.intentional} intentional, report ${reportBytes} B`,
    );

    // 3. Targeted frames: only the ambiguous accent becomes a sheet candidate,
    //    and a defect time never does.
    const plan = planReview({
      triage,
      duration_s: report.duration_s,
      looping: report.looping === true,
      sample_count: E2E_LIMITS.review_cells,
      context_times: [0.02, 0.1],
    });
    if (plan.times.length === 0) throw new Error("the ambiguous accent planned no cell");

    // 4. One real representative sheet inside the reviewed interval, then one
    //    detail copied from the same capture. Representative mode picks the
    //    accent's own velocity and jerk peaks, so the sheet lands where the
    //    report was ambiguous instead of on a fixed grid.
    const sheetEnd = round(Math.max(0.25, Math.max(...plan.times) + 0.05));
    const sheetResult = await surface.call(STORYBOARD_TOOL, {
      project: "motion-quality",
      clip: SCRATCH_FIXED_CLIP,
      skin: SCRATCH_SKIN,
      mode: "representative",
      start_s: 0,
      end_s: sheetEnd,
      sample_count: E2E_LIMITS.review_cells,
      layout: SHEET_LAYOUT,
      image_budget: E2E_LIMITS.image_budget,
    });
    const sheet = envelopeOf(sheetResult);
    const sheetPng = imageOf(sheetResult);
    const sheetShape = pngShape(sheetPng.data);
    const sheetTimes = sheet.frames.map((frame) => frame.time_s);
    const detailResult = await surface.call(STORYBOARD_TOOL, {
      handle: sheet.handle,
      detail: { kind: "onion", cell: E2E_LIMITS.detail_cell, neighbors: 1 },
    });
    const detail = envelopeOf(detailResult);
    const detailPng = imageOf(detailResult);
    const detailShape = pngShape(detailPng.data);
    log(
      `sheet: ${sheetShape.width}x${sheetShape.height} at ${sheetTimes.join(", ")} s, ` +
        `handle ${sheet.handle}; detail ${detailShape.width}x${detailShape.height}`,
    );

    // 5. The bounded repair on the duplicate only. The declared exception
    //    travels with every measurement, so the accent is not a defect and the
    //    repair is judged on the planted slide alone.
    // The accent keys are read before and after so preservation is measured
    // rather than assumed. `protected_nodes` is deliberately not used: a drift
    // correction rewrites the clip's keys, so naming the accent node there
    // refuses the whole step instead of protecting one track.
    const accentKeyPage = async () =>
      envelopeOf(
        await surface.call("animator_inspect", {
          mode: "clip_keys",
          clip: SCRATCH_FIXED_CLIP,
          node: ACCENT_NODE,
          channels: ["rotation"],
        }),
      );
    const accentBefore = await accentKeyPage();
    const repairRequest = {
      sample_count: E2E_LIMITS.sample_count,
      thresholds: REPORT_THRESHOLDS,
      contact_windows: [CONTACT_WINDOW],
      report: { frame_rate: 24, exceptions: [ACCENT_EXCEPTION] },
    };
    const repaired = envelopeOf(
      await surface.call("animator_apply", {
        base_revision: scratchRevision,
        commands: [DRIFT_STEP],
        motion_repair: repairRequest,
      }),
    );
    const repair = repaired.repair;
    if (repair.accepted !== 1) {
      throw new Error(`the drift repair was not accepted: ${JSON.stringify(repair.steps?.[0])}`);
    }
    if (repair.exception_count !== 1) throw new Error("the declared accent left the repair's report");
    const accentAfter = await accentKeyPage();
    if (!isDeepStrictEqual(accentAfter.keys, accentBefore.keys)) {
      throw new Error("the repair rewrote the declared accent keys");
    }
    log(
      `repair: ${repair.stop}, accepted ${repair.accepted}, rejected ${repair.rejected}, ` +
        `intentional kept ${repair.intentional_finding_count}`,
    );

    // 6. Compare "before" (the untouched original) with the accepted repair at
    //    matching times, over both the accent and the repaired window.
    const compareTimes = comparisonTimes({ triage, times: sheetTimes });
    const compareResult = await surface.call("animator_compare", {
      project: "motion-quality",
      sides: [
        { label: "before", clip: SCRATCH_CLIP, skin: SCRATCH_SKIN },
        { label: "after", clip: SCRATCH_FIXED_CLIP, skin: SCRATCH_SKIN },
      ],
      times_s: compareTimes,
      layout: SHEET_LAYOUT,
      image_budget: E2E_LIMITS.image_budget,
    });
    const comparison = envelopeOf(compareResult);
    const comparePng = imageOf(compareResult);
    const compareShape = pngShape(comparePng.data);

    // The reviewer also reads the field-level difference at those times, not
    // only the composed image.
    const samplesAt = async (clip) => {
      const out = [];
      for (const time of compareTimes) {
        out.push(
          envelopeOf(await surface.call("animator_sample", { clip, skin: SCRATCH_SKIN, time_s: time }))
            .sample,
        );
      }
      return out;
    };
    const original = await samplesAt(SCRATCH_CLIP);
    const fixed = await samplesAt(SCRATCH_FIXED_CLIP);
    const proposals = compareProposals({ original, first: fixed, second: original });
    log(
      `compare: ${compareTimes.length} columns ${compareShape.width}x${compareShape.height}, ` +
        `${proposals.difference_count} field differences`,
    );

    // 7. Rollback: reopen the same scratch document, repair with a checkpoint
    //    and `restore: "always"`, and prove the document comes back identical.
    envelopeOf(await surface.call("animator_open", { content: JSON.stringify(scratch.document) }));
    const beforeRepair = envelopeOf(await surface.call("animator_inspect", { mode: "snapshot" }));
    // `restore: "always"` covers a rejection stop, so the rollback run tries the
    // accepted drift step and then a candidate with no measured improvement.
    // That step is undone inside the call and the checkpoint is put back, which
    // is the whole-document rollback proof.
    const restored = envelopeOf(
      await surface.call("animator_apply", {
        base_revision: beforeRepair.revision,
        commands: [DRIFT_STEP, REJECTION_STEP],
        motion_repair: {
          ...repairRequest,
          thresholds: { ...REPORT_THRESHOLDS, loop_velocity_units_per_s: 10 },
          checkpoint: ROLLBACK_CHECKPOINT,
          restore: "always",
        },
      }),
    );
    const afterRollback = envelopeOf(await surface.call("animator_inspect", { mode: "snapshot" }));
    if (restored.repair.restored !== true) throw new Error("the rollback run did not restore its checkpoint");
    if (restored.repair.rejected !== 1) throw new Error("the rollback run recorded no rejection");
    if (restored.repair.steps?.[1]?.undone !== true) throw new Error("the rejected step was not undone");
    if (!isDeepStrictEqual(afterRollback.document, beforeRepair.document)) {
      throw new Error("the rollback left the document changed");
    }
    if (restored.repair.exception_count !== 1) throw new Error("the rollback run lost the declared accent");
    log(`rollback: restored at revision ${restored.revision}, document identical to the checkpoint`);

    // 8. Decisions and the text evidence page a reviewer reads next to the
    //    renders. The accent is kept, the defect is recorded as repaired.
    const decisions = recordDecisions({
      changes: [
        {
          status: "accepted",
          change: "keep the authored 0.08 s arm accent",
          rationale: "the pose closes fast because the clip is the accent; the report declares it intentional",
          evidence: [
            { kind: "analysis", ref: `report: ${SCRATCH_FIXED_CLIP}@defect-profile` },
            { kind: "sheet", ref: `sheet.png cells ${sheetTimes.join(", ")} s` },
          ],
        },
        {
          status: "accepted",
          change: "keep the measured drift correction on the fixed clip",
          rationale: "the planted foot slide falls from an error to zero and the accent is untouched",
          evidence: [
            { kind: "compare", ref: `compare.png at ${compareTimes.join(", ")} s` },
            { kind: "analysis", ref: "motion_repair step improved" },
          ],
        },
        {
          status: "deferred",
          change: "render a crop of every defect time",
          rationale: "a measured defect is a repair question, not an art-review frame",
          evidence: [{ kind: "analysis", ref: `report.findings kept ${triage.counts.defects} defects` }],
        },
      ],
    });
    const evidencePage = renderEvidence({
      clip: SCRATCH_FIXED_CLIP,
      revision: restored.revision,
      verdict: triage.verdict,
      triage,
      sheet: { ...plan, requested_sample_count: E2E_LIMITS.review_cells },
      handle: sheet.handle,
      comparison: proposals,
      decisions,
      notes: [
        `accent declared through report.exceptions: ${ACCENT_EXCEPTION.reason}`,
        "renders come from the native sidecar, not a browser",
      ],
    });

    const smoothness = report.checks?.find?.((row) => row.check === "smoothness");
    const accentFindings = triage.ambiguous.filter((entry) => entry.intentional === true);
    const receipt = {
      clip: SCRATCH_FIXED_CLIP,
      scratch:
        `${SCRATCH_CLIP} duplicated to ${SCRATCH_FIXED_CLIP} with a shared ` +
        `${ACCENT_KEYS[1].time_s} s ${ACCENT_NODE} accent`,
      verdict: triage.verdict,
      profile:
        `defect thresholds, ${E2E_LIMITS.sample_count} samples, ` +
        `${CONTACT_WINDOW.node} contact ${CONTACT_WINDOW.start_s}..${CONTACT_WINDOW.end_s} s`,
      findings: { ...triage.counts, report_bytes: reportBytes },
      revisions: { scratch: scratchRevision, repaired: repaired.revision, rollback: restored.revision },
      renders: {
        "sheet.png": { ...sheetShape, bytes: Buffer.byteLength(sheetPng.data, "base64") },
        "detail.png": { ...detailShape, bytes: Buffer.byteLength(detailPng.data, "base64") },
        "compare.png": { ...compareShape, bytes: Buffer.byteLength(comparePng.data, "base64") },
      },
      sheet: {
        planned: plan.times,
        sampling: sheet.sampling,
        range: sheet.range,
        times: sheetTimes,
        cell_px: sheet.layout?.cell_width ?? null,
        handle: sheet.handle,
        detail_cell: E2E_LIMITS.detail_cell,
        ghost_count: detail.ghosts?.length ?? 0,
      },
      accent: {
        authored:
          `${ACCENT_NODE} rotation ${ACCENT_KEYS[0].value} -> ${ACCENT_KEYS[1].value} rad ` +
          `over ${ACCENT_KEYS[1].time_s} s in both scratch clips`,
        exception:
          `${ACCENT_EXCEPTION.check} ${ACCENT_EXCEPTION.node} ` +
          `${ACCENT_EXCEPTION.from_s}..${ACCENT_EXCEPTION.to_s} s: ${ACCENT_EXCEPTION.reason}`,
        measured:
          accentFindings.length > 0
            ? `${accentFindings.length} finding(s) kept and marked intentional on ` +
              `${[...new Set(accentFindings.map((entry) => entry.node ?? ACCENT_NODE))].join(", ")}`
            : "no finding matched the declared interval",
        intentional_finding_count: report.intentional_finding_count ?? 0,
        smoothness_state: smoothness?.availability?.state ?? "unknown",
        keys_preserved: true,
        key_values: (accentAfter.keys ?? []).map((key) => ({
          time_s: key.time_s,
          value: key.value,
        })),
      },
      repair: {
        stop: repair.stop,
        accepted: repair.accepted,
        rejected: repair.rejected,
        exception_count: repair.exception_count,
        intentional_finding_count: repair.intentional_finding_count,
        steps: (repair.steps ?? []).map((step) => ({
          type: step.type,
          clip: step.clip,
          verdict: step.verdict,
          reason: step.reason,
          before: step.before,
          after: step.after,
          undone: step.undone === true,
        })),
      },
      rollback:
        `restore:always put the checkpoint back at revision ${restored.revision} after ` +
        `${restored.repair.accepted} accepted and ${restored.repair.rejected} rejected step(s); ` +
        "the document is identical to the pre-repair text",
      comparison: {
        sides: `${SCRATCH_CLIP} (before) vs ${SCRATCH_FIXED_CLIP} (after)`,
        times: comparison.columns?.map((column) => column.times_s[0]) ?? compareTimes,
        difference_count: proposals.difference_count,
        changed: (proposals.changed_nodes ?? []).map((entry) => entry.node).join(", ") || "none",
        identical_times: proposals.identical_times,
      },
      decisions: [
        `accepted: keep the authored accent (${ACCENT_EXCEPTION.reason})`,
        "accepted: keep the measured drift correction on the fixed clip",
        "deferred: render a crop of every defect time",
      ],
      evidence_page: evidencePage.trim(),
      files: {
        pngs: ["sheet.png", "detail.png", "compare.png"],
        page: "receipt.md",
        data: "receipt.json",
        names_only: "filenames.txt",
        scratch: "scratch/animator.ron + scratch/mutations.json",
      },
      commands: [
        'CARGO_TARGET_DIR="$PWD/runs/target" cargo build --offline --manifest-path consumers/native-preview/Cargo.toml',
        "node --test reference/review-e2e.test.mjs",
      ],
    };
    return {
      receipt,
      pngs: {
        "sheet.png": Buffer.from(sheetPng.data, "base64"),
        "detail.png": Buffer.from(detailPng.data, "base64"),
        "compare.png": Buffer.from(comparePng.data, "base64"),
      },
      scratch: { base, mutations: { patch: scratchPatch(), accent: accentCommands() } },
    };
  } finally {
    await surface.close();
  }
}
