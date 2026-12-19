// Representative frame selection and its storyboard sampling mode.
//
// Coverage:
//
//   1. the context reservation: half the cell budget, at least one, never all;
//   2. category round-robin: extremes, timing, contacts, loop seam and flagged
//      findings each keep a cell before any category gets a second one;
//   3. the budget: candidates beyond the cell budget are reported as dropped,
//      and a context cell never duplicates a selected time;
//   4. flagged intervals carry the report finding's sampling uncertainty, and a
//      severe defect wins a single-cell budget over a warning;
//   5. the planner: `mode: "representative"` builds one sorted plan that keeps
//      evenly timed context and marks every selected cell with its reason;
//   6. the composed tool over a real document: contact windows and the
//      aggregated motion report are read, the plan reaches the preview owner,
//      the sheet stays inside its image budget and a clip without candidates
//      stays context-only.
//
// The renderer is a stub, so the tests need no GPU and record the exact preview
// arguments the planner forwarded.
//
// Run with: node --test animator/mcp/tests/standalone-storyboard-representative.mjs

import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { after, before, describe, test } from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CONTEXT_REASON,
  REPRESENTATIVE_CATEGORIES,
  representativeContextCount,
  selectRepresentativePlan,
} from "../frame-selection.mjs";
import { composeStoryboard, planStoryboard, STORYBOARD_TOOL } from "../storyboard.mjs";
import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";
const captureDir = join(
  resolve(dirname(fileURLToPath(import.meta.url)), "../../.."),
  "runs/representative-motion-frames",
);

/** Minimal document: one looping moving clip and one still clip. */
const DOCUMENT = {
  schema_version: 1,
  name: "representative_frames",
  units: { pixels_per_unit: 1.0 },
  skeleton: {
    nodes: [
      {
        id: "root",
        name: "Root",
        parent: null,
        rest: {
          translation: { x: 0.0, y: 0.0 },
          rotation_rad: 0.0,
          scale: { x: 1.0, y: 1.0 },
        },
        local: {
          translation: { x: 0.0, y: 0.0 },
          rotation_rad: 0.0,
          scale: { x: 1.0, y: 1.0 },
        },
        length: null,
      },
      {
        id: "arm",
        name: "Arm",
        parent: "root",
        rest: {
          translation: { x: 0.0, y: 0.0 },
          rotation_rad: 0.0,
          scale: { x: 1.0, y: 1.0 },
        },
        local: {
          translation: { x: 0.0, y: 0.0 },
          rotation_rad: 0.0,
          scale: { x: 1.0, y: 1.0 },
        },
        length: 1.0,
      },
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  default_skin: "default",
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  clips: [
    {
      id: "wave",
      name: "Wave",
      duration_s: 1.5,
      looping: true,
      transform_tracks: [
        {
          node: "arm",
          rotation: [
            { time_s: 0.0, value: 0.0 },
            { time_s: 0.75, value: 1.0 },
            { time_s: 1.5, value: 0.0 },
          ],
        },
      ],
      events: [],
    },
    {
      id: "hold",
      name: "Hold",
      duration_s: 0.12,
      looping: false,
      transform_tracks: [],
      events: [],
    },
  ],
};

// --- stub PNG ---------------------------------------------------------------

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** One opaque PNG of the requested size. */
function png(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.concat(
    Array.from({ length: height }, () => {
      const row = Buffer.alloc(1 + width * 4, 0xff);
      row[0] = 0;
      return row;
    }),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const bodyOf = (result) => JSON.parse(result.content[0].text);
const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return bodyOf(result);
};
const failureOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  const body = bodyOf(result);
  assert.equal(body.ok, false);
  return body;
};

function stubRenderer() {
  const calls = [];
  const render = async (name, args) => {
    calls.push({ name, args });
    const width = args.columns * args.cell_width;
    const height = Math.ceil(args.times_s.length / args.columns) * args.cell_height;
    const bytes = png(width, height);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ ok: true, revision: 0, times_s: args.times_s }),
        },
        { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
      ],
      isError: false,
    };
  };
  return { calls, render };
}

const FINDINGS = [
  {
    check: "smoothness",
    kind: "jerk_spike",
    severity: "warning",
    node: "arm",
    time_s: 0.4,
    value: 9,
    uncertainty_s: 0.02,
  },
  {
    check: "support",
    kind: "foot_slide",
    severity: "error",
    node: "foot",
    time_s: 1.1,
    value: 0.2,
    uncertainty_s: 0.05,
  },
  {
    check: "joint_limits",
    kind: "joint_break",
    severity: "error",
    node: "elbow",
    time_s: 0.8,
    value: 0.1,
    uncertainty_s: 0,
  },
];

const PEAKS = [
  { reason: "velocity_peak", node: "arm", time_s: 0.7, value: 4 },
  { reason: "acceleration_peak", node: "arm", time_s: 0.9, value: 12 },
];

const WINDOWS = [{ node: "foot", start_s: 0.9, end_s: 1.2 }];

describe("representative context and category selection", () => {
  test("context reservation is half the budget, at least one and never all", () => {
    assert.equal(representativeContextCount(1), 0);
    assert.equal(representativeContextCount(2), 1);
    assert.equal(representativeContextCount(3), 1);
    assert.equal(representativeContextCount(4), 2);
    assert.equal(representativeContextCount(12), 6);
    assert.equal(representativeContextCount(0), 0);
  });

  test("every category keeps a cell before any category gets a second", () => {
    const plan = selectRepresentativePlan({
      duration_s: 1.5,
      looping: true,
      start_s: 0,
      end_s: 1.5,
      sample_count: 8,
      context_times: [0.375, 0.75, 1.125, 1.5],
      peaks: PEAKS,
      findings: FINDINGS,
      contact_windows: WINDOWS,
    });
    assert.equal(plan.requested_sample_count, 8);
    assert.equal(plan.context_count, 4);
    assert.equal(plan.selected_count, 4);
    assert.deepEqual(
      plan.selected.map((entry) => entry.kind),
      ["extreme", "timing", "contact", "loop"],
    );
    assert.deepEqual(plan.counts, {
      extreme: 1,
      timing: 1,
      contact: 1,
      loop: 1,
      flagged: 0,
      context: 4,
    });
    assert.deepEqual(
      plan.times,
      [...plan.times].sort((left, right) => left - right),
    );
  });

  test("contact windows contribute both transitions and the seam is a loop candidate", () => {
    const plan = selectRepresentativePlan({
      duration_s: 1.5,
      looping: true,
      sample_count: 4,
      context_times: [0.5],
      contact_windows: WINDOWS,
    });
    assert.deepEqual(
      plan.selected.map((entry) => entry.reason),
      ["contact_start", "loop_seam"],
    );
    assert.equal(plan.selected[0].node, "foot");
  });

  test("a defect wins a single-cell budget and a warning is dropped", () => {
    const plan = selectRepresentativePlan({
      duration_s: 1.5,
      sample_count: 1,
      context_times: [0],
      findings: FINDINGS,
    });
    assert.equal(plan.selected_count, 1);
    assert.equal(plan.context_count, 0);
    assert.equal(plan.selected[0].severity, "error");
    assert.ok(plan.dropped_count > 0);
    assert.ok(plan.times.length <= 1);
  });

  test("a context time never duplicates a selected frame", () => {
    const plan = selectRepresentativePlan({
      duration_s: 1.5,
      looping: false,
      sample_count: 4,
      context_times: [0, 0.4, 1.5],
      findings: [
        {
          check: "smoothness",
          kind: "jerk_spike",
          severity: "warning",
          time_s: 0.4,
          value: 9,
          uncertainty_s: 0.02,
        },
      ],
    });
    assert.equal(plan.times.filter((time) => Math.abs(time - 0.4) <= 1e-6).length, 1);
    assert.equal(plan.selected.length, 1);
    assert.equal(plan.context.length, 2);
    assert.ok(!plan.context.some((entry) => Math.abs(entry.time_s - 0.4) <= 1e-6));
  });

  test("a flagged interval carries the finding's sampling uncertainty", () => {
    const plan = selectRepresentativePlan({
      duration_s: 1.5,
      sample_count: 2,
      context_times: [0.75],
      findings: FINDINGS,
    });
    assert.equal(plan.intervals.length, 1);
    assert.deepEqual(plan.intervals[0], {
      kind: "contact",
      reason: "foot_slide",
      time_s: 1.1,
      from_s: 1.05,
      to_s: 1.15,
      uncertainty_s: 0.05,
    });
    assert.ok(REPRESENTATIVE_CATEGORIES.includes("flagged"));
    assert.equal(CONTEXT_REASON, "context");
  });
});

describe("representative storyboard planning", () => {
  test("plans a sorted representative sheet with evenly timed context", () => {
    const plan = planStoryboard(
      { mode: "representative", sample_count: 10, layout: {}, image_budget: {} },
      {
        duration_s: 1.5,
        looping: true,
        events: [],
        issues: [],
        representative: {
          peaks: PEAKS,
          findings: FINDINGS,
          contact_windows: WINDOWS,
        },
      },
    );
    assert.equal(plan.kind, "representative");
    assert.equal(plan.loop_end, true);
    assert.ok(plan.times.length <= 10);
    assert.deepEqual(plan.times, [...plan.times].sort((left, right) => left - right));
    assert.equal(plan.representative.requested_sample_count, 10);
    assert.equal(plan.representative.selected + plan.representative.context, plan.times.length);
    assert.ok(plan.representative.context >= 1);
    const kinds = plan.plan.map((entry) => entry.kind);
    assert.ok(kinds.includes("context"));
    assert.ok(plan.plan.some((entry) => entry.time_s === 0 && entry.reason === "loop_seam"));
    assert.ok(plan.representative.sources.includes("motion_report"));
  });

  test("a range with only context stays a representative plan", () => {
    const plan = planStoryboard(
      { mode: "representative", sample_count: 4, layout: {}, image_budget: {} },
      {
        duration_s: 1.5,
        looping: false,
        events: [],
        issues: [],
        representative: { peaks: [], findings: [], contact_windows: [] },
      },
    );
    assert.equal(plan.kind, "representative");
    assert.equal(plan.representative.selected, 0);
    assert.ok(plan.representative.context >= 1);
    assert.ok(plan.plan.every((entry) => entry.kind === "context"));
  });
});

describe("composed representative storyboard over a real document", () => {
  let store;
  let stub;
  let tool;

  before(async () => {
    store = composeTargets(await createStandalone());
    const opened = await store.call("animator_open", { content: JSON.stringify(DOCUMENT) });
    assert.equal(opened.isError, false, opened.content[0].text);
    stub = stubRenderer();
    tool = composeStoryboard(
      {
        async call(name, args) {
          if (name === "animator_native_preview") return stub.render(name, args);
          return store.call(name, args);
        },
        close: () => store.close(),
      },
      { mode: "standalone" },
    );
  });

  after(async () => {
    await tool.close();
  });

  test("reads contact windows and the motion report, then plans the sheet", async () => {
    const result = await tool.call(STORYBOARD_TOOL, {
      project: "representative",
      clip: "wave",
      mode: "representative",
      sample_count: 4,
    });
    const envelope = envelopeOf(result);
    assert.equal(envelope.sampling, "representative");
    assert.equal(envelope.duration_s, 1.5);
    assert.equal(envelope.looping, true);
    assert.deepEqual(envelope.discovery, [
      "animator_inspect",
      "animator_analyze",
      "animator_inspect",
      "animator_analyze",
    ]);
    assert.equal(envelope.representative.requested_sample_count, 4);
    assert.equal(
      envelope.representative.selected + envelope.representative.context,
      envelope.frames.length,
    );
    assert.ok(envelope.frames.some((frame) => frame.kind === "context"));
    assert.ok(envelope.frames.some((frame) => frame.reason === "loop_seam"));
    assert.ok(
      envelope.frames.every((frame) => frame.kind && frame.reason),
      "a representative cell has no reason",
    );
    const forwarded = stub.calls.at(-1);
    assert.equal(forwarded.name, "animator_native_preview");
    assert.deepEqual(forwarded.args.times_s, envelope.frames.map((frame) => frame.time_s));
    assert.equal(typeof envelope.handle, "string");
    const image = result.content.find((item) => item.type === "image");
    assert.equal(envelope.image.bytes, Buffer.from(image.data, "base64").length);
    await mkdir(captureDir, { recursive: true });
    const path = join(captureDir, "wave-representative.png");
    await writeFile(path, Buffer.from(image.data, "base64"));
    console.log(
      `representative wave: ${envelope.frames.map((frame) => `${frame.time_s}s ${frame.kind}`).join(" | ")}, ` +
        `${envelope.image.bytes} B at ${path}`
    );
  });

  test("a small image budget still yields a representative sheet", async () => {
    const envelope = envelopeOf(
      await tool.call(STORYBOARD_TOOL, {
        project: "representative",
        clip: "wave",
        mode: "representative",
        sample_count: 6,
        image_budget: { max_pixels: 90_000, max_bytes: 1_500_000 },
      }),
    );
    assert.ok(envelope.layout.pixels <= 90_000, `${envelope.layout.pixels} over budget`);
    assert.equal(envelope.image.bytes <= 1_500_000, true);
    assert.equal(envelope.frames.length, envelope.sample_count);
  });

  test("a still clip stays explicit context instead of inventing peaks", async () => {
    const envelope = envelopeOf(
      await tool.call(STORYBOARD_TOOL, {
        project: "representative",
        clip: "hold",
        mode: "representative",
        sample_count: 3,
      }),
    );
    assert.equal(envelope.sampling, "representative");
    assert.equal(envelope.representative.selected, 0);
    assert.ok(envelope.frames.every((frame) => frame.kind === "context"));
  });

  test("explicit times stay exclusive to the times plan", async () => {
    const failure = failureOf(
      await tool.call(STORYBOARD_TOOL, {
        project: "representative",
        clip: "wave",
        mode: "representative",
        times_s: [0, 0.5],
      }),
    );
    assert.equal(failure.error.code, "invalid_argument");
    assert.match(failure.error.message, /times_s requires mode times/);
  });
});
