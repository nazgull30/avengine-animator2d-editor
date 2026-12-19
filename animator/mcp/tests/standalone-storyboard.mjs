// Storyboard planning and frame map receipts for the standalone MCP surface.
//
// Coverage:
//
//   1. strict arguments: bounded clip/range/sample/layout/budget shapes, the
//      mode-exclusive fields and a standalone-only `project`;
//   2. equal-interval planning, looping end-frame handling, a single-frame clip,
//      an explicit irregular time list and a sub-range of one clip;
//   3. event and issue sampling from real `animator_select`/`animator_analyze`
//      reads, including the documented interval fallback when a clip has none;
//   4. a strict image budget: cells shrink to fit, and a budget that cannot hold
//      the smallest accepted sheet is refused instead of rendered;
//   5. the revision-bound frame map handle: replay returns the stored map
//      without a second render, expires after its lifetime, and is refused once
//      the document revision moved.
//
// A stub renderer stands in for the local sidecar, so the tests need no GPU and
// record exactly which preview arguments the planner forwarded.
//
// Run with: node --test animator/mcp/tests/standalone-storyboard.mjs

import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { after, before, describe, test } from "node:test";

import {
  composeStoryboard,
  fitLayout,
  gridOf,
  imageBytes,
  labelOf,
  parseStoryboardArgs,
  planStoryboard,
  StoryboardError,
  STORYBOARD_TOOL,
} from "../storyboard.mjs";
import { contrastRatio, decodePng, labelLines, readLabelText } from "../image-labels.mjs";
import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

/** Sample document: one looping clip with events, one still, one single shot. */
const DOCUMENT = {
  schema_version: 1,
  name: "storyboard_mcp",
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
            { time_s: 0.75, value: 0.5 },
            { time_s: 1.5, value: 1.0 },
          ],
        },
      ],
      events: [
        { id: "lift", time_s: 0.25, payload: { cue: "up" } },
        { id: "drop", time_s: 1.0, payload: { cue: "down" } },
        { id: "settle", time_s: 1.3, payload: { cue: "hold" } },
      ],
    },
    {
      id: "hold",
      name: "Hold",
      duration_s: 0.1,
      looping: false,
      transform_tracks: [],
      events: [],
    },
    {
      id: "shot",
      name: "Shot",
      duration_s: 1.0,
      looping: false,
      transform_tracks: [
        {
          node: "arm",
          translation: [
            { time_s: 0.0, value: { x: 0.0, y: 0.0 } },
            { time_s: 1.0, value: { x: 3.0, y: 0.0 } },
          ],
        },
      ],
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

/** One opaque PNG of the requested size, with an optional foot marker row. */
function png(width, height, { feet = 0 } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.concat(
    Array.from({ length: height }, (_, y) => {
      const row = Buffer.alloc(1 + width * 4, 0xff);
      row[0] = 0;
      if (y >= height - feet) {
        for (let x = 0; x < width; x += 1) {
          row[1 + x * 4] = 200;
          row[2 + x * 4] = 40;
          row[3 + x * 4] = 40;
        }
      }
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

function stubRenderer({ size, feet = 0 } = {}) {
  const calls = [];
  const render = async (name, args) => {
    calls.push({ name, args });
    const at = size ?? {
      width: args.columns * args.cell_width,
      height: Math.ceil(args.times_s.length / args.columns) * args.cell_height,
    };
    const bytes = png(at.width, at.height, { feet });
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

describe("storyboard arguments and planning", () => {
  test("plans equal intervals over a closed range and keeps the end frame", () => {
    const plan = planStoryboard(
      {
        mode: "times",
        sample_count: 4,
        layout: {},
        image_budget: {},
      },
      { duration_s: 1.5, looping: false, events: [], issues: [] },
    );
    assert.equal(plan.kind, "interval");
    assert.equal(plan.loop_end, false);
    assert.deepEqual(plan.times, [0, 0.5, 1, 1.5]);
    assert.equal(plan.irregular.length, 0);
    assert.equal(plan.duration_s, 1.5);
  });

  test("a whole looping clip samples duration / N and marks the loop end", () => {
    const plan = planStoryboard(
      { mode: "times", sample_count: 4, layout: {}, image_budget: {} },
      { duration_s: 1.5, looping: true, events: [], issues: [] },
    );
    assert.equal(plan.loop_end, true);
    assert.equal(plan.times.length, 4);
    assert.deepEqual(plan.times, [0, 0.375, 0.75, 1.125]);
    // The end frame of a looping clip is its first frame, so no cell repeats it.
    assert.ok(!plan.times.includes(1.5));
    assert.equal(plan.irregular.length, 0);
  });

  test("a single-frame clip yields exactly one labelled sample", () => {
    const plan = planStoryboard(
      { mode: "times", sample_count: 4, layout: {}, image_budget: {} },
      { duration_s: 0, looping: false, events: [], issues: [] },
    );
    assert.deepEqual(plan.times, [0]);
    assert.equal(plan.duration_s, null);
    assert.equal(plan.irregular.length, 0);
    assert.equal(labelOf(0), "#0 0.000s");
  });

  test("a sub-range keeps its closed end even on a looping clip", () => {
    const plan = planStoryboard(
      { mode: "times", sample_count: 3, start_s: 0.25, end_s: 1.0, layout: {}, image_budget: {} },
      { duration_s: 1.5, looping: true, events: [], issues: [] },
    );
    assert.equal(plan.loop_end, false);
    assert.deepEqual(plan.times, [0.25, 0.625, 1.0]);
    assert.deepEqual(plan.range, { start_s: 0.25, end_s: 1 });
  });

  test("explicit times keep their order and mark irregular intervals", () => {
    const plan = planStoryboard(
      {
        mode: "times",
        times_s: [0, 0.1, 1.0],
        layout: {},
        image_budget: {},
      },
      { duration_s: 1.0, looping: false, events: [], issues: [] },
    );
    assert.equal(plan.kind, "explicit");
    assert.deepEqual(plan.times, [0, 0.1, 1]);
    assert.equal(plan.irregular.length, 2);
    assert.deepEqual(plan.irregular[0], { from_s: 0, to_s: 0.1, gap_s: 0.1 });
    assert.equal(plan.plan[1].irregular, true);
    assert.equal(plan.plan[2].irregular, true);
    assert.equal(plan.plan[0].irregular, undefined);
  });

  test("explicit times past a looping duration wrap and are labelled", () => {
    const plan = planStoryboard(
      { mode: "times", times_s: [0, 2.0], layout: {}, image_budget: {} },
      { duration_s: 1.5, looping: true, events: [], issues: [] },
    );
    assert.deepEqual(plan.times, [0, 0.5]);
    assert.equal(plan.plan[1].requested_s, 2);
    assert.equal(plan.plan[1].wrapped, true);
  });

  test("explicit times past a one-shot duration are refused", () => {
    assert.throws(
      () =>
        planStoryboard(
          { mode: "times", times_s: [2.0], layout: {}, image_budget: {} },
          { duration_s: 1.0, looping: false, events: [], issues: [] },
        ),
      (error) => error instanceof StoryboardError && error.code === "invalid_argument",
    );
  });

  test("event sampling uses event times and marks every interval irregular", () => {
    const plan = planStoryboard(
      { mode: "events", sample_count: 4, layout: {}, image_budget: {} },
      { duration_s: 1.5, looping: true, events: [0.25, 0.4, 1.0], issues: [] },
    );
    assert.equal(plan.kind, "event");
    assert.deepEqual(plan.times, [0.25, 0.4, 1]);
    assert.equal(plan.plan[0].kind, "event");
    assert.equal(plan.irregular.length, 2);
    assert.equal(plan.plan[1].irregular, true);
    assert.equal(plan.plan[2].irregular, true);
  });

  test("event sampling without an event is a documented refusal", () => {
    assert.throws(
      () =>
        planStoryboard(
          { mode: "events", sample_count: 4, layout: {}, image_budget: {} },
          { duration_s: 1.0, looping: false, events: [], issues: [], event_count: 0 },
        ),
      (error) => error instanceof StoryboardError && error.code === "no_samples",
    );
  });

  test("issue sampling uses peak times and falls back to intervals", () => {
    const issuePlan = planStoryboard(
      { mode: "issues", sample_count: 4, layout: {}, image_budget: {} },
      { duration_s: 1.5, looping: false, events: [], issues: [0.4, 1.1] },
    );
    assert.equal(issuePlan.kind, "issue");
    assert.deepEqual(issuePlan.times, [0.4, 1.1]);
    const fallback = planStoryboard(
      { mode: "issues", sample_count: 3, layout: {}, image_budget: {} },
      { duration_s: 1.2, looping: false, events: [], issues: [] },
    );
    assert.equal(fallback.fallback, "interval");
    assert.deepEqual(fallback.times, [0, 0.6, 1.2]);
  });

  test("a range outside the clip is refused before any render", () => {
    assert.throws(
      () =>
        planStoryboard(
          { mode: "times", sample_count: 4, start_s: 2, end_s: 3, layout: {}, image_budget: {} },
          { duration_s: 1.0, looping: false, events: [], issues: [] },
        ),
      (error) => error instanceof StoryboardError && error.code === "invalid_argument",
    );
  });
});

describe("storyboard layout and budget", () => {
  test("defaults to four columns and a 256 px cell inside the pixel budget", () => {
    const layout = fitLayout({
      count: 4,
      layout: {},
      budget: { max_pixels: 2_000_000, max_bytes: 1_500_000 },
    });
    assert.deepEqual(gridOf(4, undefined), { columns: 4, rows: 1 });
    assert.equal(layout.columns, 4);
    assert.equal(layout.cell_width, 256);
    assert.equal(layout.pixels, 1024 * 256);
    assert.equal(layout.clamped, false);
  });

  test("a small pixel budget shrinks cells and reports the clamp", () => {
    const layout = fitLayout({
      count: 6,
      layout: {},
      budget: { max_pixels: 60_000, max_bytes: 1_500_000 },
    });
    assert.equal(layout.clamped, true);
    assert.ok(layout.pixels <= 60_000, `${layout.pixels} over budget`);
    assert.ok(layout.cell_width >= 64 && layout.cell_width <= 256);
    assert.equal(layout.width % layout.cell_width, 0);
  });

  test("a budget that cannot hold the smallest sheet is refused", () => {
    assert.throws(
      () =>
        fitLayout({
          count: 12,
          layout: {},
          budget: { max_pixels: 4_000, max_bytes: 1_500_000 },
        }),
      (error) => error instanceof StoryboardError && error.code === "image_budget_exceeded",
    );
  });

  test("labels carry a frame number and a three-decimal timestamp", () => {
    assert.equal(labelOf(1 / 24), "#1 0.042s");
    assert.equal(labelOf(1.5), "#36 1.500s");
    assert.deepEqual(labelLines(0, 0, false), ["#0", "0.000s"]);
    assert.deepEqual(labelLines(2, 0.1, true), ["#2!", "0.100s"]);
    assert.deepEqual(labelLines(2, 0.1, true, 1), ["#2!", "0.1s"]);
  });
});

describe("composed storyboard tool over a real document", () => {
  let store;
  let stub;
  let tool;
  let clock;

  before(async () => {
    store = composeTargets(await createStandalone());
    const opened = await store.call("animator_open", { content: JSON.stringify(DOCUMENT) });
    assert.equal(opened.isError, false, opened.content[0].text);
    stub = stubRenderer();
    clock = 1_000;
    tool = composeStoryboard(
      {
        async call(name, args) {
          if (name === "animator_native_preview") return stub.render(name, args);
          return store.call(name, args);
        },
        close: () => store.close(),
      },
      { mode: "standalone", ttlMs: 5_000, limit: 2, now: () => clock },
    );
  });

  after(async () => {
    await tool.close();
  });

  test("a looping clip is planned from the real clip timeline", async () => {
    const result = await tool.call(STORYBOARD_TOOL, {
      project: "storyboard",
      clip: "wave",
      sample_count: 4,
    });
    const envelope = envelopeOf(result);
    assert.equal(envelope.duration_s, 1.5);
    assert.equal(envelope.looping, true);
    assert.equal(envelope.loop_end, true);
    assert.equal(envelope.sampling, "interval");
    assert.deepEqual(envelope.frames.map((frame) => frame.time_s), [0, 0.375, 0.75, 1.125]);
    assert.deepEqual(envelope.frames.map((frame) => frame.label), [
      "#0 0.000s",
      "#9 0.375s",
      "#18 0.750s",
      "#27 1.125s",
    ]);
    assert.deepEqual(envelope.discovery, ["animator_inspect", "animator_analyze"]);
    assert.equal(result.content.length, 2);
    assert.equal(result.content[1].type, "image");
    assert.equal(envelope.image.bytes, imageBytes(result.content[1].data));
    assert.equal(envelope.image.local_only, true);
    assert.match(envelope.handle, /^sb-\d+-[0-9a-f]{8}$/);
    const forwarded = stub.calls.at(-1);
    assert.equal(forwarded.name, "animator_native_preview");
    assert.deepEqual(forwarded.args.times_s, envelope.frames.map((frame) => frame.time_s));
    assert.equal(forwarded.args.cell_width, envelope.layout.cell_width);
    assert.equal(forwarded.args.columns, envelope.layout.columns);
  });

  test("event sampling reads one bounded event page", async () => {
    const envelope = envelopeOf(
      await tool.call(STORYBOARD_TOOL, {
        project: "storyboard",
        clip: "wave",
        mode: "events",
      }),
    );
    assert.equal(envelope.sampling, "event");
    assert.deepEqual(envelope.frames.map((frame) => frame.time_s), [0.25, 1, 1.3]);
    assert.deepEqual(envelope.frames.map((frame) => frame.kind), [
      "event",
      "event",
      "event",
    ]);
    assert.equal(envelope.regular, false);
    assert.equal(envelope.irregular.length, 2);
    assert.equal(envelope.frames[1].irregular, true);
    assert.ok(envelope.discovery.includes("animator_select"));
  });

  test("a clip without events and a clip without issues stay explicit", async () => {
    const noEvents = failureOf(
      await tool.call(STORYBOARD_TOOL, {
        project: "storyboard",
        clip: "shot",
        mode: "events",
      }),
    );
    assert.equal(noEvents.error.code, "no_samples");
    assert.equal(noEvents.error.message.includes("no events"), true);
    const fallback = envelopeOf(
      await tool.call(STORYBOARD_TOOL, { project: "storyboard", clip: "shot", sample_count: 3 }),
    );
    assert.equal(fallback.sampling, "interval");
    assert.deepEqual(fallback.frames.map((frame) => frame.time_s), [0, 0.5, 1]);
    assert.equal(fallback.issue_count, 0);
  });

  test("the returned sheet carries readable labels on every cell", async () => {
    const result = await tool.call(STORYBOARD_TOOL, {
      project: "storyboard",
      clip: "wave",
      times_s: [0, 0.1, 1.0],
    });
    const envelope = envelopeOf(result);
    const layout = envelope.layout;
    const image = decodePng(Buffer.from(result.content[1].data, "base64"));
    assert.equal(image.width, layout.width);
    assert.equal(image.height, layout.height);
    assert.equal(envelope.regular, false);
    assert.equal(envelope.labels.painted, true);
    assert.equal(envelope.labels.irregular_marked, true);
    assert.ok(contrastRatio(envelope.labels.ink, envelope.labels.chip_color) >= 7);
    const geometry = envelope.labels.geometry;
    for (const frame of envelope.frames) {
      const chip = frame.label_chip;
      assert.ok(chip.x >= 0 && chip.y >= 0);
      assert.ok(chip.x + chip.width <= layout.columns * layout.cell_width);
      const cellLeft = frame.cell.column * layout.cell_width;
      const cellTop = frame.cell.row * (layout.cell_height + layout.caption_height);
      assert.ok(layout.caption_height > 0, "the sheet reserves no caption band");
      assert.equal(chip.x, cellLeft, `${frame.index} caption left edge`);
      assert.equal(chip.y, cellTop + layout.cell_height, `${frame.index} caption is not below the artwork`);
      assert.equal(chip.width, layout.cell_width, `${frame.index} caption width`);
      assert.equal(chip.height, layout.caption_height, `${frame.index} caption height`);
      assert.ok(chip.y + chip.height <= cellTop + layout.cell_height + layout.caption_height);
    }
    const read = readLabelText(image, {
      layout,
      geometry,
      chips: envelope.frames.map((frame) => frame.label_chip),
    });
    assert.deepEqual(
      read,
      envelope.frames.map((frame) => frame.label_lines),
      "the pixels do not carry the frame map text",
    );
    assert.deepEqual(read, [
      ["#0", "0.000s"],
      ["#2!", "0.100s"],
      ["#24!", "1.000s"],
    ]);
    // The irregular marker is the only warm ink; a regular cell stays white.
    assert.equal(envelope.frames[0].label_chip.y, envelope.frames[2].label_chip.y);
    const scan = (chip) => {
      const counts = { ink: 0, irregular: 0, chip: 0 };
      for (let y = chip.y; y < chip.y + chip.height; y += 1) {
        for (let x = chip.x; x < chip.x + chip.width; x += 1) {
          const at = (y * image.width + x) * 4;
          const pixel = [image.pixels[at], image.pixels[at + 1], image.pixels[at + 2]];
          if (pixel.join() === envelope.labels.ink.join()) counts.ink += 1;
          else if (pixel.join() === envelope.labels.irregular_ink.join()) counts.irregular += 1;
          else if (pixel.join() === envelope.labels.chip_color.join()) counts.chip += 1;
        }
      }
      return counts;
    };
    const regular = scan(envelope.frames[0].label_chip);
    assert.ok(regular.ink > 0, "a regular label has no white ink");
    assert.equal(regular.irregular, 0, "a regular label carries warning ink");
    const marked = scan(envelope.frames[1].label_chip);
    assert.ok(marked.irregular > 0, "an irregular label carries no warning ink");
    assert.ok(marked.ink > 0, "an irregular label has no white timestamp ink");
    assert.ok(marked.chip > 0, "the label chip is not opaque behind its text");
    console.log(
      `labels: ${read.map((pair) => pair.join(" ")).join(" | ")}, contrast ${envelope.labels.contrast}:1, ` +
        `scale ${geometry.scale}, chip ${geometry.chip_width}x${geometry.chip_height}`,
    );
  });

  test("caption bands keep the rendered feet visible at 64px", async () => {
    const feetStub = stubRenderer({ feet: 4 });
    const feetTool = composeStoryboard(
      {
        async call(name, args) {
          if (name === "animator_native_preview") return feetStub.render(name, args);
          return store.call(name, args);
        },
      },
      { mode: "standalone" },
    );
    const result = await feetTool.call(STORYBOARD_TOOL, {
      project: "storyboard",
      clip: "wave",
      times_s: [0, 0.5],
      layout: { columns: 2, cell_width: 64, cell_height: 64 },
    });
    const envelope = envelopeOf(result);
    const layout = envelope.layout;
    const image = decodePng(Buffer.from(result.content[1].data, "base64"));
    assert.equal(layout.cell_width, 64);
    assert.equal(layout.cell_height, 64);
    assert.ok(layout.caption_height > 0, "no caption band was reserved");
    assert.equal(image.height, layout.height);
    assert.equal(image.width, layout.width);
    for (const frame of envelope.frames) {
      const left = frame.cell.column * layout.cell_width;
      const artworkTop = frame.cell.row * (layout.cell_height + layout.caption_height);
      const foot = artworkTop + layout.cell_height - 1;
      const at = (foot * image.width + left + 8) * 4;
      assert.deepEqual(
        [image.pixels[at], image.pixels[at + 1], image.pixels[at + 2]],
        [200, 40, 40],
        `${frame.index} lost the last artwork row`
      );
      assert.equal(frame.label_chip.y, artworkTop + layout.cell_height);
      for (let y = artworkTop; y < artworkTop + layout.cell_height; y += 1) {
        const caption = (y * image.width + left + 1) * 4;
        assert.notDeepEqual(
          [image.pixels[caption], image.pixels[caption + 1], image.pixels[caption + 2]],
          envelope.labels.chip_color,
          `${frame.index} label overlaps artwork row ${y - artworkTop}`
        );
      }
    }
    console.log(
      `64px feet: caption ${layout.caption_height}px below ${layout.cell_height}px artwork, ` +
        `${envelope.frames.length} cells`
    );
  });

  test("a one-sample request is exactly one labelled cell", async () => {
    const result = await tool.call(STORYBOARD_TOOL, {
      project: "storyboard",
      clip: "hold",
      sample_count: 1,
    });
    const envelope = envelopeOf(result);
    assert.equal(envelope.sample_count, 1);
    assert.equal(envelope.duration_s, 0.1);
    assert.equal(envelope.layout.columns, 1);
    assert.equal(envelope.frames.length, 1);
    const [frame] = envelope.frames;
    assert.deepEqual(frame.cell, { column: 0, row: 0 });
    assert.equal(frame.frame, 0);
    assert.equal(frame.time_s, 0);
    assert.equal(frame.label, "#0 0.000s");
    assert.deepEqual(frame.label_lines, ["#0", "0.000s"]);
    assert.equal(envelope.labels.painted, true);
    assert.equal(envelope.image.labels_painted, true);
  });

  test("the frame map handle replays without a second render and expires", async () => {
    const first = envelopeOf(
      await tool.call(STORYBOARD_TOOL, { project: "storyboard", clip: "wave", sample_count: 2 }),
    );
    const renders = stub.calls.length;
    const replay = envelopeOf(await tool.call(STORYBOARD_TOOL, { handle: first.handle }));
    assert.equal(replay.cached, true);
    assert.equal(replay.handle, first.handle);
    assert.deepEqual(replay.frames, first.frames);
    assert.deepEqual(replay.layout, first.layout);
    assert.equal(stub.calls.length, renders);
    assert.equal(replay.expires_at_ms, first.expires_at_ms);
    clock += 5_000;
    const expired = failureOf(await tool.call(STORYBOARD_TOOL, { handle: first.handle }));
    assert.equal(expired.error.code, "handle_expired");
  });

  test("a handle from another revision is refused", async () => {
    const envelope = envelopeOf(
      await tool.call(STORYBOARD_TOOL, { project: "storyboard", clip: "wave", sample_count: 2 }),
    );
    const edit = await store.call("animator_apply", {
      base_revision: envelope.revision,
      command: {
        type: "set_keyframe",
        clip: "wave",
        node: "arm",
        channel: "rotation",
        time_s: 0.5,
        value: 0.25,
        interpolation: { mode: "linear" },
      },
    });
    assert.equal(edit.isError, false, edit.content[0].text);
    const stale = failureOf(await tool.call(STORYBOARD_TOOL, { handle: envelope.handle }));
    assert.equal(stale.error.code, "handle_stale");
    assert.ok(stale.error.message.includes(String(envelope.revision)));
  });

  test("a sheet over the byte budget is refused with its measured size", async () => {
    const failure = failureOf(
      await tool.call(STORYBOARD_TOOL, {
        project: "storyboard",
        clip: "wave",
        sample_count: 2,
        image_budget: { max_bytes: 1024 },
      }),
    );
    assert.equal(failure.error.code, "image_budget_exceeded");
    assert.equal(failure.error.max_bytes, 1024);
    assert.ok(failure.error.bytes > 1024);
  });

  test("a render that disagrees with the frame map is refused", async () => {
    const wrongTimes = composeStoryboard(
      {
        async call(name, args) {
          if (name !== "animator_native_preview") return store.call(name, args);
          const shifted = { ...args, times_s: args.times_s.map((time) => time + 0.5) };
          return stubRenderer().render(name, shifted);
        },
      },
      { mode: "standalone" },
    );
    const shifted = failureOf(
      await wrongTimes.call(STORYBOARD_TOOL, { project: "storyboard", clip: "wave", sample_count: 2 }),
    );
    assert.equal(shifted.error.code, "preview_mismatch");
    assert.match(shifted.error.message, /do not match the frame map/);
    const wrongSize = composeStoryboard(
      {
        async call(name, args) {
          if (name !== "animator_native_preview") return store.call(name, args);
          return stubRenderer({ size: { width: 512, height: 512 } }).render(name, args);
        },
      },
      { mode: "standalone" },
    );
    const sized = failureOf(
      await wrongSize.call(STORYBOARD_TOOL, { project: "storyboard", clip: "wave", sample_count: 2 }),
    );
    assert.equal(sized.error.code, "preview_mismatch");
    assert.match(sized.error.message, /returned 512x512/);
  });
});

describe("storyboard argument validation", () => {
  const invalid = (args, pattern, mode = "standalone") => {
    const parsed = parseStoryboardArgs(args, { mode });
    assert.equal(parsed.ok, false, JSON.stringify(args));
    assert.match(parsed.message, pattern);
  };

  test("rejects unknown fields and a missing clip", () => {
    invalid({ project: "p", clip: "wave", cells: 3 }, /unknown field cells/);
    invalid({ project: "p" }, /clip must be a nonempty string/);
    invalid({ project: "p", clip: "wave", sample_count: 0 }, /sample_count must be an integer/);
    invalid({ project: "p", clip: "wave", sample_count: 13 }, /sample_count must be an integer/);
    invalid({ project: "p", clip: "wave", mode: "peaks" }, /mode must be one of/);
    invalid(
      { project: "p", clip: "wave", times_s: [0], sample_count: 2 },
      /pass either times_s or sample_count/,
    );
    invalid(
      { project: "p", clip: "wave", times_s: [0], mode: "events" },
      /times_s and mode events\/issues are exclusive/,
    );
    invalid(
      { project: "p", clip: "wave", include_events: true, mode: "events" },
      /include_events only merges/,
    );
    invalid({ project: "p", clip: "wave", start_s: 1, end_s: 1 }, /end_s must be greater/);
    invalid({ project: "p", clip: "wave", layout: { cell_width: 32 } }, /cell_width must be an integer/);
    invalid({ project: "p", clip: "wave", layout: { columns: 7 } }, /columns must be an integer/);
    invalid({ project: "p", clip: "wave", layout: { gutter: 2 } }, /unknown layout field gutter/);
    invalid({ project: "p", clip: "wave", image_budget: { max_bytes: 8 } }, /at least 1024/);
    invalid(
      { project: "p", clip: "wave", image_budget: { max_bytes: 4_718_593 } },
      /max_bytes must not exceed 4718592/,
    );
    invalid(
      { project: "p", clip: "wave", image_budget: { max_pixels: 3_145_729 } },
      /max_pixels must not exceed 3145728/,
    );
    invalid(
      { project: "p", clip: "wave", image_budget: { max_pixels: 4096, max_bytes: 4096, dpi: 2 } },
      /unknown image_budget field dpi/,
    );
    invalid({ clip: "wave" }, /project must be a nonempty string/);
    invalid({ project: "p", clip: "wave", handle: "sb-1-deadbeef" }, /handle replay accepts only handle/);
    invalid({ project: "p", clip: "wave", handle: "short" }, /handle must be a frame map handle/);
    invalid({ project: "p", clip: "wave" }, /project locates sidecar assets and is standalone-only/, "bridge");
  });

  test("a bridge request never carries a sidecar project", () => {
    const parsed = parseStoryboardArgs(
      {
        clip: "wave",
        skin: "default",
        sample_count: 2,
        start_s: 0,
        end_s: 1,
        layout: { columns: 2, cell_width: 128, cell_height: 128 },
        image_budget: { max_pixels: 100_000, max_bytes: 90_000 },
      },
      { mode: "bridge" },
    );
    assert.equal(parsed.ok, true, parsed.message);
    assert.equal(Object.hasOwn(parsed.request, "project"), false);
    assert.deepEqual(parsed.request.image_budget, { max_pixels: 100_000, max_bytes: 90_000 });
  });

  test("bridge mode forwards to animator_preview and keeps the schema", async () => {
    const calls = [];
    const tool = composeStoryboard(
      {
        async call(name, args) {
          calls.push({ name, args });
          if (name === "animator_inspect") {
            return {
              content: [{ type: "text", text: JSON.stringify({ ok: true, revision: 2, summary: { default_skin: "default" } }) }],
            };
          }
          if (name === "animator_analyze") {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    ok: true,
                    revision: 2,
                    summary: { duration_s: 2, looping: false, issue_count: 0 },
                  }),
                },
              ],
            };
          }
          return {
            content: [
              { type: "text", text: JSON.stringify({ ok: true, revision: 2, times_s: args.times_s }) },
              {
                type: "image",
                data: png(
                  args.columns * args.cell_width,
                  Math.ceil(args.times_s.length / args.columns) * args.cell_height,
                ).toString("base64"),
                mimeType: "image/png",
              },
            ],
          };
        },
      },
      { mode: "bridge" },
    );
    const envelope = envelopeOf(await tool.call(STORYBOARD_TOOL, { clip: "wave", sample_count: 3 }));
    assert.equal(envelope.revision, 2);
    assert.deepEqual(envelope.frames.map((frame) => frame.time_s), [0, 1, 2]);
    assert.equal(calls.at(-1).name, "animator_preview");
  });
});
