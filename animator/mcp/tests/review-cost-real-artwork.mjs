// Real-artwork review cost: actual PNG and text bytes from a scratch rig.
//
// The synthetic benchmark in `review-cost-harness.mjs` measures the accounting
// a workflow causes with a stub renderer. This harness measures the same two
// methods — one preview per frame and one representative sheet — with the
// production native preview sidecar over a scratch project that carries the
// committed Orbit artwork, so the PNG bytes are the renderer's own compression
// of real textures and the text bytes are the real envelopes.
//
// It also prepares the blinded samples the independent Astra review consumes:
// two clips per category (timing seam, contact slide, silhouette break,
// intentional accent) plus two clean controls, rendered at the same eight
// timestamps. Samples are shuffled into `blinded/case-NN.png` with a
// category-free manifest; the mapping, the analyzer evidence and the expected
// findings live in a separate `answer-key.json`.
//
// No model, judge or paid API is called. Images stay on this host and are
// never sent to a provider.

import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { composeScope } from "../scope.mjs";
import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";
import { composeNativePreview, NATIVE_PREVIEW_BIN_ENV, NATIVE_PREVIEW_ROOT_ENV } from "../native-preview.mjs";
import { composeStoryboard, STORYBOARD_TOOL } from "../storyboard.mjs";
import { planReview, triageFindings } from "../../../reference/review/workflow.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const WORK = path.join(REPO, "runs", "review-cost-real");
const RIG = path.join(WORK, "rig");
const ORBIT_DOC = path.join(REPO, "examples", "orbit", "animator.ron");
const ORBIT_PARTS = path.join(REPO, "examples", "orbit", "parts");
const DEFAULT_BIN = path.join(REPO, "runs", "animator", "target", "debug", "avengine-animator-native-preview");
const BYTES_PER_TOKEN = 4;

/** Grid every workflow shares: 24 fps, frames 0..24, 256 px cells. */
export const REAL_BRIEF = Object.freeze({
  project: "rig",
  skin: "orbit",
  fps: 24,
  first_frame: 0,
  last_frame: 24,
  cell_px: 256,
  columns: 4,
  /** Eight of the 25 grid times, so both methods see identical timestamps. */
  sheet_frames: Object.freeze([0, 3, 6, 9, 12, 15, 18, 21]),
});

const LINEAR = Object.freeze({ mode: "linear" });

function frameTimes(frames) {
  return frames.map((frame) => Math.round((frame / REAL_BRIEF.fps) * 1e6) / 1e6);
}

/** The scratch rig is one real project mutated in memory, never written over. */
export const SCRATCH_CLIPS = Object.freeze([
  {
    id: "clean_sway",
    name: "Clean Sway",
    looping: true,
    category: "clean",
    keys: { rotation: [["upper_arm.L", [[0, 0], [0.25, 0.25], [0.5, 0], [0.75, -0.25], [1, 0]]]] },
    expect: { defect: [] },
  },
  {
    id: "clean_nod",
    name: "Clean Nod",
    looping: true,
    category: "clean",
    keys: { rotation: [["head", [[0, 0], [0.25, 0.12], [0.5, 0], [0.75, -0.12], [1, 0]]]] },
    expect: { defect: [] },
  },
  {
    id: "timing_seam_body",
    name: "Timing Seam Body",
    looping: true,
    category: "timing",
    keys: { translation: [["pelvis", [[0, { x: 0, y: 117 }], [0.5, { x: 12, y: 117 }], [1, { x: 34, y: 117 }]]]] },
    expect: { defect: ["loop_gap"] },
  },
  {
    id: "timing_seam_chest",
    name: "Timing Seam Chest",
    looping: true,
    category: "timing",
    keys: { rotation: [["chest", [[0, 0], [0.5, 0.2], [1, 0.7]]]] },
    expect: { defect: ["loop_gap"] },
  },
  {
    id: "contact_slide_shin_l",
    name: "Contact Slide Shin L",
    looping: false,
    category: "contact",
    keys: { translation: [["shin.L", [[0, { x: 0, y: -51 }], [1, { x: 28, y: -51 }]]]] },
    contact: { node: "shin.L", start_s: 0.05, end_s: 0.9, max_slide_units: 0.5 },
    expect: { defect: ["foot_slide"] },
  },
  {
    id: "contact_slide_shin_r",
    name: "Contact Slide Shin R",
    looping: false,
    category: "contact",
    keys: { translation: [["shin.R", [[0, { x: 0, y: -51 }], [1, { x: -45, y: -51 }]]]] },
    contact: { node: "shin.R", start_s: 0.05, end_s: 0.9, max_slide_units: 0.5 },
    expect: { defect: ["foot_slide"] },
  },
  {
    id: "silhouette_detach_shin",
    name: "Silhouette Detach Shin",
    looping: false,
    category: "silhouette",
    keys: {
      translation: [
        [
          "shin.L",
          [
            [0, { x: 0, y: -51 }],
            [0.45, { x: 0, y: -51 }],
            [0.5, { x: 130, y: -91 }],
            [0.55, { x: 0, y: -51 }],
            [1, { x: 0, y: -51 }],
          ],
        ],
      ],
    },
    ground_nodes: ["shin.L"],
    expect: { defect: ["joint_break"] },
  },
  {
    id: "silhouette_detach_forearm",
    name: "Silhouette Detach Forearm",
    looping: false,
    category: "silhouette",
    keys: {
      translation: [
        [
          "forearm.R",
          [
            [0, { x: 0, y: -54 }],
            [0.45, { x: 0, y: -54 }],
            [0.5, { x: -120, y: -104 }],
            [0.55, { x: 0, y: -54 }],
            [1, { x: 0, y: -54 }],
          ],
        ],
      ],
    },
    ground_nodes: ["forearm.R"],
    expect: { defect: ["joint_break"] },
  },
  {
    id: "accent_snap_forearm",
    name: "Accent Snap Forearm",
    looping: true,
    category: "accent",
    keys: { rotation: [["forearm.L", [[0, 0], [0.42, 0], [0.46, 1.4], [0.5, 0], [1, 0]]]] },
    accent: { from_s: 0.4, to_s: 0.52, reason: "authored snap accent" },
    expect: { defect: [], accent: true },
  },
  {
    id: "accent_snap_arm",
    name: "Accent Snap Arm",
    looping: true,
    category: "accent",
    keys: { rotation: [["upper_arm.R", [[0, 0], [0.4, 0], [0.45, -1.2], [0.5, 0], [1, 0]]]] },
    accent: { from_s: 0.38, to_s: 0.52, reason: "authored throw accent" },
    expect: { defect: [], accent: true },
  },
]);

/**
 * Compact follow-up evidence, only for the cases the blinded review left open.
 *
 * The review in `runs/blind-sheet-review.json` answered eight cases with high or
 * medium confidence and left these three unsettled: case-07 named the seam but
 * was unsure, case-09 reported a silhouette break on a clean control, and
 * case-10 guessed a contact slide on a clip the key calls a seam. Each follow-up
 * is one small sheet around the disputed interval at the same 24 fps, so a
 * reviewer sees the wrap or the false positive without a second full sweep.
 *
 * The case ids come from the deterministic shuffle in this file; the run fails
 * loudly if the shuffle ever renumbers them instead of silently retargeting.
 */
export const FOLLOWUP_CASES = Object.freeze([
  Object.freeze({
    case_id: "case-07",
    clip: "timing_seam_chest",
    reason: "medium confidence on a correct timing seam; the wrap needs a nearer look",
    frames: Object.freeze([22, 23, 0, 1]),
  }),
  Object.freeze({
    case_id: "case-09",
    clip: "clean_sway",
    reason: "clean control reported as a silhouette break; the overlap interval needs context",
    frames: Object.freeze([4, 5, 6, 7]),
  }),
  Object.freeze({
    case_id: "case-10",
    clip: "timing_seam_body",
    reason: "low confidence and a mislabel; the wrap is the disputed interval",
    frames: Object.freeze([22, 23, 0, 1]),
  }),
]);

/** Follow-up cells are 160 px so one disputed interval stays a small image. */
export const FOLLOWUP_CELL_PX = 160;
/** Analyze sampling for the review stage, matching the committed brief. */
export const REVIEW_SAMPLE_COUNT = 65;
/** Bounded planned sheet for the metrics-first review. */
export const REVIEW_PLAN_CELLS = 4;

/** Review reports the key records next to each sample. */
const DEFECT_THRESHOLDS = Object.freeze({
  joint_break_units: 0.5,
  loop_gap_units: 0.5,
  loop_velocity_units_per_s: 10,
});
const CONTACT_THRESHOLDS = Object.freeze({ joint_break_units: 20, speed_units_per_s: 500 });
const SILHOUETTE_THRESHOLDS = Object.freeze({
  joint_break_units: 0.5,
  speed_units_per_s: 300,
  ground_y_units: 0,
});
const TIMING_THRESHOLDS = Object.freeze({ joint_break_units: 1000, loop_gap_units: 0.5 });
const POLISH_THRESHOLDS = Object.freeze({
  loop_gap_units: 0.5,
  loop_velocity_units_per_s: 0.5,
  speed_units_per_s: 100,
  rotation_rad_per_s: 3,
  jerk_units_per_s3: 500,
});

function keyed(time_s, value) {
  return { time_s, value, interpolation: { ...LINEAR } };
}

/** One scratch clip with only the tracks it declares, so defects stay isolated. */
function buildClip(spec) {
  const clip = {
    id: spec.id,
    name: spec.name,
    duration_s: 1,
    looping: spec.looping,
    mask: null,
    transform_tracks: [],
    attachment_tracks: [],
    draw_order_tracks: [],
    events: [],
  };
  const trackOf = (node, channel) => {
    let track = clip.transform_tracks.find((entry) => entry.node === node);
    if (!track) {
      track = { node, translation: [], rotation: [], scale: [] };
      clip.transform_tracks.push(track);
    }
    if (channel !== "translation" && channel !== "rotation") throw new Error("unsupported channel");
    return track;
  };
  for (const channel of ["translation", "rotation"]) {
    for (const [node, keys] of spec.keys[channel] ?? []) {
      const track = trackOf(node, channel);
      track[channel] = keys.map(([time_s, value]) => keyed(time_s, value));
    }
  }
  return clip;
}

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function shuffle(values, seed) {
  const result = [...values];
  const random = seeded(seed);
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function textOf(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  return content
    .filter((item) => item?.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("");
}

function imageOf(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  return content.find((item) => item?.type === "image" && typeof item.data === "string") ?? null;
}

function envelopeOf(result) {
  try {
    const parsed = JSON.parse(textOf(result));
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** Width and height of the first PNG in a reply, or null. */
function pngSize(result) {
  const image = imageOf(result);
  if (!image) return null;
  const buffer = Buffer.from(image.data, "base64");
  if (buffer.length < 24) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** One measured call: client bytes, PNG bytes and wall clock. */
function measured(name, args, result, started_at) {
  const images = Array.isArray(result?.content)
    ? result.content.filter((item) => item?.type === "image" && typeof item.data === "string")
    : [];
  const text = textOf(result);
  return {
    tool: name,
    ok: result?.isError !== true,
    args_bytes: Buffer.byteLength(JSON.stringify(args ?? {})),
    text_out_bytes: Buffer.byteLength(text),
    image_count: images.length,
    png_size: pngSize(result),
    image_png_bytes: images.reduce(
      (total, image) => total + Buffer.from(image.data, "base64").length,
      0,
    ),
    image_wire_bytes: images.reduce((total, image) => total + image.data.length, 0),
    duration_ms: Math.round(performance.now() - started_at),
  };
}

function sumRows(rows, key) {
  return rows.reduce((total, row) => total + (row[key] ?? 0), 0);
}

/** The report request the review stage triages; thresholds match the key. */
function reviewProfile(spec) {
  const request = {
    clip: spec.id,
    skin: REAL_BRIEF.skin,
    sample_count: REVIEW_SAMPLE_COUNT,
    mode: "report",
    report: { frame_rate: REAL_BRIEF.fps },
  };
  if (spec.category === "timing") request.thresholds = { ...TIMING_THRESHOLDS };
  else if (spec.category === "contact") {
    request.thresholds = { ...CONTACT_THRESHOLDS };
    request.contact_windows = [{ ...spec.contact }];
  } else if (spec.category === "silhouette") {
    request.thresholds = { ...SILHOUETTE_THRESHOLDS, ground_nodes: [...spec.ground_nodes] };
  } else request.thresholds = { ...DEFECT_THRESHOLDS };
  return request;
}

/**
 * Run the real metrics-first review on one clip: triage the report, plan a
 * bounded sheet over the ambiguous intervals only, and render it when the plan
 * asks for frames. Returns measured client calls and bytes.
 */
async function runReviewStage({ recorder, storyboard, spec }) {
  const request = reviewProfile(spec);
  const rows = [];
  const started = performance.now();
  const report = await recorder.call("animator_analyze", request);
  rows.push(measured("animator_analyze", request, report, started));
  const body = envelopeOf(report);
  if (body?.ok !== true) throw new Error(`review analyze refused for ${spec.id}`);
  const triage = triageFindings({
    findings: body.report.findings ?? [],
    duration_s: 1,
    sample_dt_s: 1 / REAL_BRIEF.fps,
  });
  const plan = planReview({
    triage,
    duration_s: 1,
    looping: spec.looping,
    sample_count: REVIEW_PLAN_CELLS,
    contact_windows: spec.contact ? [{ ...spec.contact }] : [],
  });
  if (plan.times.length > 0) {
    const layout = {
      columns: Math.min(REAL_BRIEF.columns, plan.times.length),
      cell_width: REAL_BRIEF.cell_px,
      cell_height: REAL_BRIEF.cell_px,
    };
    const sheetStarted = performance.now();
    const sheet = await storyboard.call(STORYBOARD_TOOL, {
      project: REAL_BRIEF.project,
      clip: spec.id,
      skin: REAL_BRIEF.skin,
      times_s: plan.times,
      layout,
    });
    const row = measured(STORYBOARD_TOOL, { times_s: plan.times }, sheet, sheetStarted);
    if (row.ok !== true || row.image_count !== 1) {
      throw new Error(`${spec.id}: review sheet failed: ${textOf(sheet).slice(0, 200)}`);
    }
    rows.push(row);
  }
  return {
    verdict: triage.verdict,
    findings: triage.counts.total,
    defects: triage.counts.defects,
    ambiguous: triage.counts.ambiguous,
    planned_times_s: plan.times,
    planned_cells: plan.times.length,
    calls: rows.length,
    images: sumRows(rows, "image_count"),
    png_bytes: sumRows(rows, "image_png_bytes"),
    wire_bytes: sumRows(rows, "image_wire_bytes"),
    text_in_bytes: sumRows(rows, "args_bytes"),
    text_out_bytes: sumRows(rows, "text_out_bytes"),
    duration_ms: sumRows(rows, "duration_ms"),
  };
}

/**
 * Render one compact sheet for each ambiguous case, write it under a blinded
 * folder, and keep the clip mapping in a key outside that folder. Returns the
 * measured follow-up cost.
 */
async function renderFollowups({ native, order }) {
  const dir = path.join(WORK, "followups");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const rows = [];
  const manifest = [];
  const keyCases = [];
  for (const follow of FOLLOWUP_CASES) {
    const spec = SCRATCH_CLIPS.find((entry) => entry.id === follow.clip);
    if (spec === undefined) throw new Error(`follow-up names unknown clip ${follow.clip}`);
    const index = order.findIndex((entry) => entry.id === follow.clip);
    const caseId = `case-${String(index + 1).padStart(2, "0")}`;
    if (caseId !== follow.case_id) {
      throw new Error(`follow-up ${follow.case_id} now maps to ${caseId}; the shuffle changed`);
    }
    const times = frameTimes(follow.frames);
    const started = performance.now();
    const result = await native.call("animator_native_preview", {
      project: REAL_BRIEF.project,
      clip: spec.id,
      skin: REAL_BRIEF.skin,
      times_s: times,
      cell_width: FOLLOWUP_CELL_PX,
      cell_height: FOLLOWUP_CELL_PX,
      columns: times.length,
    });
    const row = measured("animator_native_preview", { times_s: times }, result, started);
    if (row.ok !== true || row.image_count !== 1) {
      throw new Error(`${spec.id}: follow-up failed: ${textOf(result).slice(0, 200)}`);
    }
    const image = imageOf(result);
    if (image === null) throw new Error(`${spec.id}: follow-up had no PNG`);
    const bytes = Buffer.from(image.data, "base64");
    const file = `${caseId}.png`;
    await writeFile(path.join(dir, file), bytes);
    rows.push(row);
    manifest.push({
      id: caseId,
      file,
      times_s: times,
      png_bytes: bytes.length,
      pixel_size: `${times.length * FOLLOWUP_CELL_PX}x${FOLLOWUP_CELL_PX}`,
    });
    keyCases.push({
      id: caseId,
      file,
      clip: spec.id,
      clip_name: spec.name,
      category: spec.category,
      reason: follow.reason,
      disputed_times_s: times,
      png_size: row.png_size,
    });
  }
  await writeFile(
    path.join(dir, "manifest.json"),
    `${JSON.stringify(
      {
        note:
          "Blinded follow-up inputs for ambiguous cases only. Ids, files and times; " +
          "the clip, category and reason are in followups-key.json outside this folder.",
        prompt:
          "Re-read only these disputed intervals: does the extra evidence change the " +
          "earlier label, and on which cells?",
        cases: manifest,
      },
      null,
      2,
    )}\n`,
  );
  const keyPath = path.join(WORK, "followups-key.json");
  await writeFile(
    keyPath,
    `${JSON.stringify(
      {
        note:
          "Key for the follow-up evidence in followups/. Keep it away from the review " +
          "inputs. No model, provider call or image upload is involved.",
        generated_from: "animator/mcp/tests/review-cost-real-artwork.mjs",
        selected_because: "the blinded review left these cases at medium or low confidence, or wrong",
        cases: keyCases,
      },
      null,
      2,
    )}\n`,
  );
  return {
    dir: path.relative(REPO, dir),
    key: path.relative(REPO, keyPath),
    key_separate: !path.resolve(keyPath).startsWith(`${path.resolve(dir)}${path.sep}`),
    count: rows.length,
    cell_px: FOLLOWUP_CELL_PX,
    calls: rows.length,
    images: sumRows(rows, "image_count"),
    png_bytes: sumRows(rows, "image_png_bytes"),
    wire_bytes: sumRows(rows, "image_wire_bytes"),
    text_in_bytes: sumRows(rows, "args_bytes"),
    text_out_bytes: sumRows(rows, "text_out_bytes"),
    duration_ms: sumRows(rows, "duration_ms"),
  };
}

/** Resolve the sidecar the host configured, or report the gap instead of guessing. */
export function resolveSidecar(env = process.env) {
  const bin = env[NATIVE_PREVIEW_BIN_ENV] ?? DEFAULT_BIN;
  const root = env[NATIVE_PREVIEW_ROOT_ENV] ?? WORK;
  if (!existsSync(bin)) {
    return {
      ok: false,
      gap:
        `native preview sidecar not built at ${path.relative(REPO, bin)}; run ` +
        "`cargo build --offline --manifest-path consumers/native-preview/Cargo.toml` " +
        `with CARGO_TARGET_DIR=${path.join(REPO, "runs", "animator", "target")} and set ` +
        `${NATIVE_PREVIEW_BIN_ENV} / ${NATIVE_PREVIEW_ROOT_ENV} to measure real artwork`,
    };
  }
  return { ok: true, bin, root, env: { [NATIVE_PREVIEW_BIN_ENV]: bin, [NATIVE_PREVIEW_ROOT_ENV]: root } };
}

async function copyArtwork() {
  const parts = path.join(RIG, "parts");
  await mkdir(parts, { recursive: true });
  for (const name of await readdir(ORBIT_PARTS)) {
    if (name.endsWith(".png")) await copyFile(path.join(ORBIT_PARTS, name), path.join(parts, name));
  }
}

async function scratchDocument(store) {
  const opened = await store.call("animator_open", { content: await readFile(ORBIT_DOC, "utf8") });
  const openedBody = envelopeOf(opened);
  if (openedBody?.ok !== true) throw new Error("scratch rig base did not open");
  const exported = await store.call("animator_export", { format: "json" });
  const body = envelopeOf(exported);
  if (body?.ok !== true) throw new Error("scratch rig export failed");
  const document = JSON.parse(body.document);

  // The scratch rig keeps the real skeleton, slots, skin and textures, drops
  // the IK helper nodes that rest-relative checks would always flag, and
  // replaces every clip with the authored set.
  document.name = "Review Scratch Rig";
  document.skeleton.nodes = document.skeleton.nodes.filter(
    (node) => node.id !== "joint_1" && node.id !== "joint_2",
  );
  document.constraints = [];
  document.clips = SCRATCH_CLIPS.map(buildClip);

  const replaced = await store.call("animator_apply", {
    base_revision: openedBody.revision,
    command: { type: "replace_document", document },
  });
  if (envelopeOf(replaced)?.ok !== true) {
    throw new Error(`scratch rig was refused: ${textOf(replaced).slice(0, 300)}`);
  }
  return document;
}

async function analyze(owner, spec, report = {}) {
  const request = {
    clip: spec.id,
    skin: REAL_BRIEF.skin,
    sample_count: 65,
    mode: "report",
    report: { frame_rate: REAL_BRIEF.fps, ...report },
  };
  if (spec.category === "timing") request.thresholds = { ...TIMING_THRESHOLDS };
  else if (spec.category === "contact") {
    request.thresholds = { ...CONTACT_THRESHOLDS };
    request.contact_windows = [{ ...spec.contact }];
  } else if (spec.category === "silhouette") {
    request.thresholds = { ...SILHOUETTE_THRESHOLDS, ground_nodes: [...spec.ground_nodes] };
  } else if (spec.category === "accent") {
    request.thresholds = { ...DEFECT_THRESHOLDS };
  } else request.thresholds = { ...DEFECT_THRESHOLDS };
  const result = await owner.call("animator_analyze", request);
  const body = envelopeOf(result);
  if (body?.ok !== true) throw new Error(`analyze refused for ${spec.id}`);
  const findings = body.report.findings.map((finding) => ({
    kind: finding.kind,
    node: finding.node,
    time_s: finding.time_s,
    value: finding.value,
    intentional: finding.intentional ?? null,
  }));
  return {
    thresholds: request.thresholds,
    contact_windows: request.contact_windows ?? null,
    kinds: [...new Set(findings.map((finding) => finding.kind))].sort(),
    findings: findings.length,
    rows: findings,
  };
}

async function accentPolish(owner, spec) {
  const request = {
    clip: spec.id,
    skin: REAL_BRIEF.skin,
    sample_count: 65,
    mode: "report",
    thresholds: { ...POLISH_THRESHOLDS },
    report: {
      frame_rate: REAL_BRIEF.fps,
      exceptions: [
        {
          check: "smoothness",
          from_s: spec.accent.from_s,
          to_s: spec.accent.to_s,
          reason: spec.accent.reason,
          stylization: true,
        },
      ],
    },
  };
  const body = envelopeOf(await owner.call("animator_analyze", request));
  if (body?.ok !== true) throw new Error(`accent polish refused for ${spec.id}`);
  const annotated = body.report.findings.filter((finding) => finding.intentional !== null);
  return {
    thresholds: request.thresholds,
    exceptions: request.report.exceptions,
    findings: body.report.findings.length,
    intentional_findings: annotated.length,
    reasons: [...new Set(annotated.map((finding) => finding.intentional.reason))].sort(),
    stylized: annotated.every((finding) => finding.intentional.stylization === true),
    rows: body.report.findings.map((finding) => ({
      kind: finding.kind,
      node: finding.node,
      time_s: finding.time_s,
      reason: finding.intentional?.reason ?? null,
    })),
  };
}

function analyzerVerdict(spec, detect, polish) {
  const detected = detect.kinds;
  if (spec.category === "accent") {
    return {
      ok:
        polish.findings === 0
          ? false
          : detect.findings === 0 && polish.intentional_findings > 0 && polish.stylized,
      expected: { defect: [], accent: true },
    };
  }
  return {
    ok: spec.expect.defect.every((kind) => detected.includes(kind)),
    expected: { defect: [...spec.expect.defect] },
  };
}

/**
 * Run the real-artwork benchmark and write the receipt, blinded samples and the
 * separate answer key. Returns the receipt; `ok: false` with `gap` means the
 * sidecar was not available and nothing was written.
 */
export async function runRealArtworkBenchmark({ env = process.env } = {}) {
  const sidecar = resolveSidecar(env);
  if (!sidecar.ok) return { ok: false, gap: sidecar.gap };

  await mkdir(WORK, { recursive: true });
  await copyArtwork();
  const blinded = path.join(WORK, "blinded");
  await rm(blinded, { recursive: true, force: true });
  await mkdir(blinded, { recursive: true });

  const store = await createStandalone();
  const scoped = composeScope(store, { mode: "standalone", env: sidecar.env });
  const targets = composeTargets(scoped);
  const internal = [];
  let insideComposedTool = false;
  const recorder = {
    async call(name, args) {
      const started = performance.now();
      const result = await targets.call(name, args);
      if (insideComposedTool) internal.push(measured(name, args ?? {}, result, started));
      return result;
    },
    close: () => targets.close?.(),
  };
  const native = composeNativePreview(recorder, { mode: "standalone", env: sidecar.env });
  const storyboard = composeStoryboard(native, { mode: "standalone" });

  try {
    await scratchDocument(recorder);
    const frames = frameTimes(
      Array.from({ length: REAL_BRIEF.last_frame - REAL_BRIEF.first_frame + 1 }, (_, index) => index),
    );
    const sheetTimes = frameTimes(REAL_BRIEF.sheet_frames);

    const perClip = {};
    const order = shuffle(SCRATCH_CLIPS, 20260601);
    for (const spec of SCRATCH_CLIPS) {
      // Method 1: one preview per frame on the shared grid.
      const sweep = [];
      for (const time_s of frames) {
        const started = performance.now();
        const result = await native.call("animator_native_preview", {
          project: REAL_BRIEF.project,
          clip: spec.id,
          skin: REAL_BRIEF.skin,
          times_s: [time_s],
          cell_width: REAL_BRIEF.cell_px,
          cell_height: REAL_BRIEF.cell_px,
          columns: 1,
        });
        const row = measured("animator_native_preview", { times_s: [time_s] }, result, started);
        if (row.ok !== true || row.image_count !== 1) {
          throw new Error(`${spec.id}: frame preview at ${time_s}s failed: ${textOf(result).slice(0, 200)}`);
        }
        sweep.push(row);
      }

      // Method 2: one sheet over exactly eight of the same timestamps.
      internal.length = 0;
      const started = performance.now();
      insideComposedTool = true;
      let sheet;
      try {
        sheet = await storyboard.call(STORYBOARD_TOOL, {
          project: REAL_BRIEF.project,
          clip: spec.id,
          skin: REAL_BRIEF.skin,
          times_s: sheetTimes,
          layout: {
            columns: REAL_BRIEF.columns,
            cell_width: REAL_BRIEF.cell_px,
            cell_height: REAL_BRIEF.cell_px,
          },
        });
      } finally {
        insideComposedTool = false;
      }
      const sheetRow = measured(STORYBOARD_TOOL, { times_s: sheetTimes }, sheet, started);
      const sheetBody = envelopeOf(sheet);
      if (sheetRow.ok !== true || sheetBody?.ok !== true || sheetRow.image_count !== 1) {
        throw new Error(`${spec.id}: storyboard failed: ${textOf(sheet).slice(0, 300)}`);
      }
      const internalRows = [...internal];
      const internalText = sumRows(internalRows, "args_bytes") + sumRows(internalRows, "text_out_bytes");

      perClip[spec.id] = {
        category: spec.category,
        looping: spec.looping,
        frames: frames.length,
        sheet_times_s: sheetTimes.map((time_s) => Math.round(time_s * 1e6) / 1e6),
        per_frame: {
          calls: sweep.length,
          images: sumRows(sweep, "image_count"),
          png_size: sweep[0].png_size,
          png_bytes: sumRows(sweep, "image_png_bytes"),
          wire_bytes: sumRows(sweep, "image_wire_bytes"),
          text_in_bytes: sumRows(sweep, "args_bytes"),
          text_out_bytes: sumRows(sweep, "text_out_bytes"),
          duration_ms: sumRows(sweep, "duration_ms"),
        },
        storyboard: {
          calls: 1,
          images: 1,
          png_size: sheetRow.png_size,
          png_bytes: sheetRow.image_png_bytes,
          wire_bytes: sheetRow.image_wire_bytes,
          text_in_bytes: sheetRow.args_bytes,
          text_out_bytes: sheetRow.text_out_bytes,
          internal_calls: internalRows.length,
          internal_text_bytes: internalText,
          duration_ms: sheetRow.duration_ms,
        },
      };
      perClip[spec.id].review = await runReviewStage({ recorder, storyboard, spec });
    }

    const followups = await renderFollowups({ native, order });
    const review = {};
    for (const key of [
      "calls",
      "images",
      "png_bytes",
      "wire_bytes",
      "text_in_bytes",
      "text_out_bytes",
      "duration_ms",
    ]) {
      review[key] = sumRows(
        Object.values(perClip).map((clip) => clip.review),
        key,
      );
    }
    review.clips = Object.keys(perClip).length;
    review.planned_sheet_calls = Object.values(perClip).filter(
      (clip) => clip.review.planned_cells > 0,
    ).length;
    review.verdicts = Object.fromEntries(
      Object.entries(perClip).map(([id, clip]) => [id, clip.review.verdict]),
    );

    const ids = Object.keys(perClip);
    const totals = {
      per_frame: {},
      storyboard: {},
    };
    for (const key of ["calls", "images", "png_bytes", "wire_bytes", "text_in_bytes", "text_out_bytes", "duration_ms"]) {
      totals.per_frame[key] = sumRows(ids.map((id) => perClip[id].per_frame), key);
      totals.storyboard[key] = sumRows(ids.map((id) => perClip[id].storyboard), key);
    }
    totals.storyboard.internal_calls = sumRows(
      ids.map((id) => perClip[id].storyboard),
      "internal_calls",
    );
    totals.storyboard.internal_text_bytes = sumRows(
      ids.map((id) => perClip[id].storyboard),
      "internal_text_bytes",
    );
    const savings = {
      client_calls: totals.per_frame.calls - totals.storyboard.calls,
      png_bytes: totals.per_frame.png_bytes - totals.storyboard.png_bytes,
      wire_bytes: totals.per_frame.wire_bytes - totals.storyboard.wire_bytes,
      text_out_bytes: totals.per_frame.text_out_bytes - totals.storyboard.text_out_bytes,
      png_percent:
        totals.per_frame.png_bytes === 0
          ? 0
          : Math.round(
              (1 - totals.storyboard.png_bytes / totals.per_frame.png_bytes) * 1000,
            ) / 10,
      wire_percent:
        totals.per_frame.wire_bytes === 0
          ? 0
          : Math.round(
              (1 - totals.storyboard.wire_bytes / totals.per_frame.wire_bytes) * 1000,
            ) / 10,
    };

    // Review samples: same eight times, one sheet per clip, shuffled ids.
    const cases = [];
    const keyCases = [];
    for (let index = 0; index < order.length; index += 1) {
      const spec = order[index];
      const id = `case-${String(index + 1).padStart(2, "0")}`;
      const file = `${id}.png`;
      const rendered = await native.call("animator_native_preview", {
        project: REAL_BRIEF.project,
        clip: spec.id,
        skin: REAL_BRIEF.skin,
        times_s: sheetTimes,
        cell_width: REAL_BRIEF.cell_px,
        cell_height: REAL_BRIEF.cell_px,
        columns: REAL_BRIEF.columns,
      });
      const image = imageOf(rendered);
      if (!image) throw new Error(`${spec.id}: sample sheet had no PNG`);
      const bytes = Buffer.from(image.data, "base64");
      await writeFile(path.join(blinded, file), bytes);

      const detect = await analyze(recorder, spec);
      const polish = spec.category === "accent" ? await accentPolish(recorder, spec) : null;
      const verdict = analyzerVerdict(spec, detect, polish);
      cases.push({
        id,
        file,
        times_s: sheetTimes.map((time_s) => Math.round(time_s * 1e6) / 1e6),
        png_bytes: bytes.length,
        pixel_size: `${REAL_BRIEF.columns * REAL_BRIEF.cell_px}x${Math.ceil(sheetTimes.length / REAL_BRIEF.columns) * REAL_BRIEF.cell_px}`,
      });
      keyCases.push({
        id,
        file,
        category: spec.category,
        clip: spec.id,
        clip_name: spec.name,
        looping: spec.looping,
        expected: verdict.expected,
        analyzer: detect,
        ...(polish ? { accent_polish: polish } : {}),
        verdict_ok: verdict.ok,
      });
    }
    // Follow-up evidence: ambiguous cases only, compact cells, key outside.
    await writeFile(
      path.join(blinded, "manifest.json"),
      `${JSON.stringify(
        {
          note:
            "Blinded review inputs only: case ids, files and timestamps. The category, " +
            "clip and analyzer evidence are in answer-key.json outside this folder.",
          prompt:
            "For each case say whether the sheet shows a timing seam, a contact slide, " +
            "a silhouette break, an intentional accent, or no problem, and where in the sheet.",
          cases,
        },
        null,
        2,
      )}\n`,
    );
    const keyPath = path.join(WORK, "answer-key.json");
    await writeFile(
      keyPath,
      `${JSON.stringify(
        {
          note:
            "Answer key for the blinded samples in blinded/. Keep it away from the review " +
            "inputs until the review is finished.",
          seed: 20260601,
          generated_from: "animator/mcp/tests/review-cost-real-artwork.mjs",
          times_s: sheetTimes,
          cases: keyCases,
        },
        null,
        2,
      )}\n`,
    );

    const receipt = {
      format: 1,
      brief: {
        project: REAL_BRIEF.project,
        skin: REAL_BRIEF.skin,
        fps: REAL_BRIEF.fps,
        frames: [REAL_BRIEF.first_frame, REAL_BRIEF.last_frame],
        grid_times_s: frames,
        cell_px: REAL_BRIEF.cell_px,
        columns: REAL_BRIEF.columns,
        sheet_frames: REAL_BRIEF.sheet_frames,
        sheet_times_s: sheetTimes,
        clips: SCRATCH_CLIPS.map((spec) => spec.id),
      },
      artwork: {
        source: "examples/orbit/parts",
        project: path.relative(REPO, RIG),
        textures: (await readdir(path.join(RIG, "parts"))).filter((name) => name.endsWith(".png")).length,
      },
      sidecar: { bin: path.relative(REPO, sidecar.bin), root: path.relative(REPO, sidecar.root) },
      per_clip: perClip,
      totals,
      savings,
      review,
      followups,
      provider: {
        measured: false,
        provider_calls: 0,
        billed_tokens: null,
        reason: "No model, judge or paid API is called. Images stay on this host.",
      },
      estimates: {
        text_tokens_per_method: {
          per_frame: Math.ceil(
            (totals.per_frame.text_in_bytes + totals.per_frame.text_out_bytes) / BYTES_PER_TOKEN,
          ),
          storyboard: Math.ceil(
            (totals.storyboard.text_in_bytes + totals.storyboard.text_out_bytes) / BYTES_PER_TOKEN,
          ),
        },
        image_tokens: null,
        note: "Text tokens are a bytes/4 estimate, not provider usage.",
      },
      samples: {
        blinded_dir: path.relative(REPO, blinded),
        count: cases.length,
        key: path.relative(REPO, keyPath),
        key_separate: !keyPath.startsWith(`${blinded}${path.sep}`),
        categories: Object.fromEntries(
          ["clean", "timing", "contact", "silhouette", "accent"].map((category) => [
            category,
            keyCases.filter((entry) => entry.category === category).length,
          ]),
        ),
        analyzer_ok: keyCases.every((entry) => entry.verdict_ok),
      },
    };
    await writeFile(path.join(WORK, "receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
    return { ok: true, receipt };
  } finally {
    await native.close?.();
  }
}

/** One-line figures a report or a test failure can quote. */
export function summarize(receipt) {
  const { totals, savings } = receipt;
  return (
    `real artwork, ${receipt.brief.clips.length} clips: per-frame ${totals.per_frame.calls} calls ` +
    `${totals.per_frame.png_bytes} B PNG, sheet ${totals.storyboard.calls} calls ` +
    `${totals.storyboard.png_bytes} B PNG, saves ${savings.png_percent}% PNG ` +
    `(${savings.png_bytes} B), ${savings.client_calls} calls, ${savings.text_out_bytes} B text out`
  );
}

/** Runnable directly: measure, write samples and print the summary. */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runRealArtworkBenchmark();
  if (!result.ok) {
    process.stderr.write(`real-artwork benchmark skipped: ${result.gap}\n`);
    process.exit(0);
  }
  process.stdout.write(`${JSON.stringify(result.receipt, null, 2)}\n`);
  process.stdout.write(`\n${summarize(result.receipt)}\n`);
  process.stdout.write(
    `samples: ${result.receipt.samples.count} in ${result.receipt.samples.blinded_dir}, ` +
      `answer key ${result.receipt.samples.key}\n`,
  );
}
