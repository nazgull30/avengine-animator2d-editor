// Synchronized comparison planning, composition and tool receipts for MCP.
//
// Coverage:
//
//   1. strict arguments: exactly two sides, unique labels, exclusive sample
//      modes, standalone-only `project` and the bounded layout/budget shapes;
//   2. planning: equal durations default to shared seconds, unequal durations
//      default to normalized phase with per-side times, explicit times/phase,
//      an `end_s` clamped to the shorter clip and refused explicit times;
//   3. layout: header and footer bands are measured with the cells and the sheet
//      shrinks into its pixel budget, refusing a budget no accepted cell fits;
//   4. the composed sheet: two artwork rows stacked under labelled columns and
//      over labelled rows, with the image shape, direction and compact metadata
//      the tool returns;
//   5. the additive surface: discovery reports every owner call and the tool
//      list keeps the legacy names untouched.
//
// A stub owner stands in for the local sidecar, so the tests need no GPU and
// record exactly which preview arguments the comparison forwarded.
//
// Run with: node --test animator/mcp/tests/standalone-compare.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { describe, test } from "node:test";

import {
  COMPARE_ROWS,
  COMPARISON_TOOL,
  ComparisonError,
  DEFAULT_COMPARE_SAMPLES,
  composeComparison,
  composeComparisonSheet,
  comparisonLabelChips,
  fitComparisonLayout,
  parseComparisonArgs,
  planComparison,
} from "../comparison.mjs";
import { decodePng, readLabelText } from "../image-labels.mjs";
import { DEFAULT_SAMPLE_COUNT, imageBytes } from "../storyboard.mjs";
import { COMPARISON_TOOL_NAMES, LEGACY_TOOL_NAMES, PROJECT_TOOL_NAMES } from "../protocol.mjs";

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

/** One opaque PNG of the requested size, filled with one RGB colour. */
function png(width, height, [red, green, blue]) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.concat(
    Array.from({ length: height }, () => {
      const row = Buffer.alloc(1 + width * 4);
      for (let x = 0; x < width; x += 1) {
        row[1 + x * 4] = red;
        row[2 + x * 4] = green;
        row[3 + x * 4] = blue;
        row[4 + x * 4] = 255;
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
const imageOf = (result) => {
  const item = result.content.find((entry) => entry.type === "image");
  assert.ok(item, "the comparison returns one image");
  return decodePng(Buffer.from(item.data, "base64"));
};
/** The returned PNG bytes, decoded only where a test needs pixels. */
const pngOf = (result) => {
  const item = result.content.find((entry) => entry.type === "image");
  assert.ok(item, "the comparison returns one image");
  return Buffer.from(item.data, "base64");
};

/** One owner whose analyze answers the given timelines and whose previews are solid rows. */
function stubOwner({ timelines = [], revision = 7 } = {}) {
  const calls = [];
  const owner = {
    async call(name, args) {
      calls.push({ name, args });
      if (name === "animator_inspect") {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ ok: true, revision, summary: { default_skin: "default" } }),
            },
          ],
          isError: false,
        };
      }
      if (name === "animator_analyze") {
        const side = timelines.find((entry) => entry.clip === args.clip) ?? {};
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                revision,
                summary: {
                  duration_s: side.duration_s ?? 1,
                  looping: side.looping === true,
                },
              }),
            },
          ],
          isError: false,
        };
      }
      if (name === "animator_native_preview") {
        const color = name === "animator_native_preview" ? [10, 20, 30] : [40, 50, 60];
        const width = args.columns * args.cell_width;
        const height = Math.ceil(args.times_s.length / args.columns) * args.cell_height;
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ ok: true, revision, times_s: args.times_s }),
            },
            { type: "image", data: png(width, height, color).toString("base64"), mimeType: "image/png" },
          ],
          isError: false,
        };
      }
      throw new Error(`unexpected owner call ${name}`);
    },
  };
  return { calls, owner };
}

const secondsRequest = (overrides = {}) => ({
  sides: [
    { label: "before", clip: "walk", skin: "rig" },
    { label: "after", clip: "walk_fixed" },
  ],
  basis: "auto",
  sample_count: 3,
  layout: {},
  image_budget: { max_pixels: 2_000_000, max_bytes: 1_500_000 },
  ...overrides,
});

describe("comparison arguments", () => {
  test("accepts two labelled sides and keeps storyboard defaults", () => {
    const parsed = parseComparisonArgs({
      project: "orbit",
      sides: [{ clip: "a" }, { clip: "b" }],
    });
    assert.equal(parsed.ok, true, parsed.message);
    assert.equal(parsed.request.sides[0].label, "A");
    assert.equal(parsed.request.sides[1].label, "B");
    assert.equal(parsed.request.sample_count, DEFAULT_COMPARE_SAMPLES);
    assert.equal(DEFAULT_COMPARE_SAMPLES, DEFAULT_SAMPLE_COUNT);
    assert.deepEqual(parsed.request.image_budget, { max_pixels: 2_000_000, max_bytes: 1_500_000 });
  });

  test("requires exactly two unique nonempty sides", () => {
    const cases = [
      [{ sides: [{ clip: "a" }] }, "exactly 2 sides"],
      [{ sides: [{ clip: "a" }, { clip: "b" }, { clip: "c" }] }, "exactly 2 sides"],
      [{ sides: [{ clip: "a" }, { clip: "" }] }, "sides\\[1\\]\\.clip"],
      [{ sides: [{ clip: "a", label: "A" }, { clip: "b", label: "A" }] }, "duplicate side label"],
      [{ sides: [{ clip: "a", extra: 1 }, { clip: "b" }] }, "unknown side field extra"],
      [{ sides: [{ clip: "a", label: "" }, { clip: "b" }] }, "sides\\[0\\]\\.label"],
    ];
    for (const [args, pattern] of cases) {
      const parsed = parseComparisonArgs({ project: "orbit", ...args });
      assert.equal(parsed.ok, false);
      assert.match(parsed.message, new RegExp(pattern));
    }
  });

  test("keeps sample modes and project ownership explicit", () => {
    const base = { sides: [{ clip: "a" }, { clip: "b" }] };
    const cases = [
      [{ ...base, times_s: [0], sample_count: 2 }, "either times_s or sample_count"],
      [{ ...base, phase: [0], sample_count: 2 }, "either phase or sample_count"],
      [{ ...base, times_s: [0], phase: [0] }, "either times_s or phase"],
      [{ ...base, basis: "phase", times_s: [0] }, "basis phase is exclusive"],
      [{ ...base, phase: [0], basis: "seconds" }, "phase implies basis phase"],
      [{ ...base, basis: "phase", start_s: 0 }, "exclusive with times_s"],
      [{ ...base, basis: "median" }, "basis must be one of"],
      [{ ...base, start_s: 1, end_s: 1 }, "end_s must be greater"],
      [{ ...base, layout: { columns: 3, cell_width: 256 } }, "unknown layout field columns"],
      [{ ...base, layout: { cell_height: 32 } }, "cell_height must be"],
      [{ ...base, image_budget: { max_bytes: 10 } }, "max_bytes must be an integer of at least 1024"],
      [
        { ...base, image_budget: { max_pixels: 9_000_000 } },
        "max_pixels must not exceed 3145728",
      ],
    ];
    for (const [args, pattern] of cases) {
      const parsed = parseComparisonArgs({ project: "orbit", ...args });
      assert.equal(parsed.ok, false, JSON.stringify(args));
      assert.match(parsed.message, new RegExp(pattern));
    }
    const standalone = parseComparisonArgs({ ...base, project: "orbit" });
    assert.equal(standalone.ok, true, standalone.message);
    assert.equal(standalone.request.project, "orbit");
    const missing = parseComparisonArgs({ ...base });
    assert.equal(missing.ok, false);
    assert.match(missing.message, /project must be/);
  });
});

describe("comparison planning", () => {
  test("equal durations default to shared seconds columns", () => {
    const plan = planComparison(
      { basis: "auto", sample_count: 3, image_budget: {}, layout: {} },
      [
        { label: "A", clip: "a", duration_s: 1.5, looping: false },
        { label: "B", clip: "b", duration_s: 1.5, looping: false },
      ],
    );
    assert.equal(plan.basis, "seconds");
    assert.deepEqual(plan.columns.map((column) => column.times_s), [
      [0, 0],
      [0.75, 0.75],
      [1.5, 1.5],
    ]);
    assert.deepEqual(plan.columns.map((column) => column.frame), [0, 18, 36]);
    assert.equal(plan.columns[1].label, "0.750s");
    assert.deepEqual(plan.range, { start_s: 0, end_s: 1.5 });
  });

  test("unequal durations default to normalized phase with per-side seconds", () => {
    const plan = planComparison(
      { basis: "auto", sample_count: 3, image_budget: {}, layout: {} },
      [
        { label: "A", clip: "a", duration_s: 1, looping: false },
        { label: "B", clip: "b", duration_s: 2, looping: false },
      ],
    );
    assert.equal(plan.basis, "phase");
    assert.deepEqual(plan.columns.map((column) => column.phase), [0, 0.5, 1]);
    assert.deepEqual(plan.columns.map((column) => column.label), ["0%", "50%", "100%"]);
    assert.deepEqual(plan.columns.map((column) => column.times_s), [
      [0, 0],
      [0.5, 1],
      [1, 2],
    ]);
    assert.equal(plan.columns[0].frame, undefined);
  });

  test("explicit times stay shared and an over-long end clamps with a receipt", () => {
    const explicit = planComparison(
      {
        basis: "auto",
        times_s: [0.25, 0.5, 0.25],
        image_budget: {},
        layout: {},
      },
      [
        { label: "A", clip: "a", duration_s: 1, looping: false },
        { label: "B", clip: "b", duration_s: 1, looping: false },
      ],
    );
    assert.equal(explicit.basis, "seconds");
    assert.deepEqual(explicit.columns.map((column) => column.times_s[0]), [0.25, 0.5]);
    const clamped = planComparison(
      { basis: "seconds", sample_count: 2, end_s: 3, image_budget: {}, layout: {} },
      [
        { label: "A", clip: "a", duration_s: 1, looping: false },
        { label: "B", clip: "b", duration_s: 2, looping: false },
      ],
    );
    assert.deepEqual(clamped.range, { start_s: 0, end_s: 1 });
    assert.equal(clamped.truncated_to_s, 1);
  });

  test("explicit times past the shorter clip and ignored phase windows are refused", () => {
    assert.throws(
      () =>
        planComparison(
          { basis: "seconds", times_s: [1.5], image_budget: {}, layout: {} },
          [
            { label: "A", clip: "a", duration_s: 1, looping: false },
            { label: "B", clip: "b", duration_s: 2, looping: false },
          ],
        ),
      (error) =>
        error instanceof ComparisonError &&
        error.code === "invalid_argument" &&
        /shorter clip duration 1s/.test(error.message),
    );
    assert.throws(
      () =>
        planComparison(
          { basis: "phase", sample_count: 2, start_s: 0, image_budget: {}, layout: {} },
          [
            { label: "A", clip: "a", duration_s: 1, looping: false },
            { label: "B", clip: "b", duration_s: 2, looping: false },
          ],
        ),
      /ignores start_s and end_s/,
    );
  });
});

describe("comparison layout and sheet", () => {
  test("fits the header, two rows and footer bands into the pixel budget", () => {
    const roomy = fitComparisonLayout({
      columns: 3,
      cell_width: 256,
      cell_height: 256,
      budget: { max_pixels: 2_000_000 },
      header_chars: 7,
      footer_chars: 8,
    });
    assert.ok(roomy.pixels <= 2_000_000);
    assert.equal(roomy.rows, COMPARE_ROWS);
    assert.equal(roomy.width, roomy.columns * roomy.cell_width);
    assert.equal(
      roomy.height,
      roomy.header_height + COMPARE_ROWS * (roomy.cell_height + roomy.footer_height),
    );
    const tight = fitComparisonLayout({
      columns: 3,
      cell_width: 256,
      cell_height: 256,
      budget: { max_pixels: 120_000 },
      header_chars: 7,
      footer_chars: 8,
    });
    assert.ok(tight.cell_width < 256 || tight.cell_height < 256);
    assert.ok(tight.pixels <= 120_000);
    assert.throws(
      () =>
        fitComparisonLayout({
          columns: 6,
          cell_width: 512,
          cell_height: 512,
          budget: { max_pixels: 1_024 },
          header_chars: 7,
          footer_chars: 8,
        }),
      (error) => error instanceof ComparisonError && error.code === "image_budget_exceeded",
    );
  });

  test("stacks rows under column headers and over row labels", () => {
    const layout = fitComparisonLayout({
      columns: 2,
      cell_width: 64,
      cell_height: 64,
      budget: { max_pixels: 2_000_000 },
      header_chars: 7,
      footer_chars: 4,
    });
    const first = decodePng(png(layout.artwork_width, layout.cell_height, [10, 20, 30]));
    const second = decodePng(png(layout.artwork_width, layout.cell_height, [40, 50, 60]));
    const composed = composeComparisonSheet({
      layout,
      column_lines: [["#0", "0.000s"], ["#18", "0.750s"]],
      row_lines: [["A", "1.500s"], ["B", "1.500s"]],
      images: [first, second],
    });
    assert.equal(composed.image.width, layout.width);
    assert.equal(composed.image.height, layout.height);
    const pixel = (x, y) => {
      const at = (y * composed.image.width + x) * 4;
      return [...composed.image.pixels.subarray(at, at + 3)];
    };
    assert.deepEqual(pixel(layout.cell_width + 4, layout.header_height + 4), [10, 20, 30]);
    assert.deepEqual(pixel(layout.cell_width + 4, layout.header_height + layout.cell_height + layout.footer_height + 4), [40, 50, 60]);
    assert.deepEqual(pixel(1, 1), [5, 8, 13]);
    assert.deepEqual(composed.header_texts, [["#0", "0.000s"], ["#18", "0.750s"]]);
    assert.deepEqual(composed.footer_texts, [["A", "1.500s"], ["B", "1.500s"]]);
    assert.ok(imageBytes(composed.data) > 0);
  });
});

describe("animator_compare tool", () => {
  test("renders one phase-aligned sheet with compact metadata and full discovery", async () => {
    const { calls, owner } = stubOwner({
      timelines: [
        { clip: "walk", duration_s: 1, looping: false },
        { clip: "walk_fixed", duration_s: 2, looping: false },
      ],
    });
    const tool = composeComparison(owner);
    const result = await tool.call(COMPARISON_TOOL, {
      project: "orbit",
      sides: [
        { label: "before", clip: "walk", skin: "rig" },
        { label: "after", clip: "walk_fixed" },
      ],
      sample_count: 3,
    });
    const body = envelopeOf(result);
    assert.equal(body.comparison, true);
    assert.equal(body.basis, "phase");
    assert.equal(body.sample_count, 3);
    assert.deepEqual(
      body.columns.map((column) => column.times_s),
      [
        [0, 0],
        [0.5, 1],
        [1, 2],
      ],
    );
    assert.deepEqual(body.columns.map((column) => column.phase), [0, 0.5, 1]);
    assert.deepEqual(body.columns.map((column) => column.header), [
      ["0%", "phase"],
      ["50%", "phase"],
      ["100%", "phase"],
    ]);
    assert.deepEqual(body.sides.map((side) => side.label), ["before", "after"]);
    assert.deepEqual(body.sides.map((side) => side.duration_s), [1, 2]);
    assert.deepEqual(body.labels.rows_text, [
      ["before", "1.000s"],
      ["after", "2.000s"],
    ]);
    assert.deepEqual(body.labels.header_texts, [
      ["0%", "phase"],
      ["50%", "phase"],
      ["100%", "phase"],
    ]);
    assert.equal(body.framing, "document");
    // The painted glyphs, not just the metadata, carry both names and percents.
    const painted = decodePng(pngOf(result));
    const chips = comparisonLabelChips(body.layout);
    assert.deepEqual(
      readLabelText(painted, {
        layout: body.layout,
        geometry: body.labels.header_geometry,
        chips: chips.header,
      }),
      body.labels.header_texts,
    );
    assert.deepEqual(
      readLabelText(painted, {
        layout: body.layout,
        geometry: body.labels.footer_geometry,
        chips: chips.footer,
      }),
      body.labels.rows_text,
    );
    assert.deepEqual(body.discovery, [
      "animator_inspect",
      "animator_analyze",
      "animator_analyze",
      "animator_native_preview",
      "animator_native_preview",
    ]);
    const previewCalls = calls.filter((call) => call.name === "animator_native_preview");
    assert.equal(previewCalls.length, 2);
    assert.deepEqual(previewCalls[0].args.times_s, [0, 0.5, 1]);
    assert.deepEqual(previewCalls[1].args.times_s, [0, 1, 2]);
    assert.equal(previewCalls[0].args.cell_width, body.layout.cell_width);
    assert.equal(previewCalls[1].args.columns, 3);
    assert.equal(previewCalls[0].args.project, "orbit");
    const image = imageOf(result);
    assert.equal(image.width, body.layout.width);
    assert.equal(image.height, body.layout.height);
    assert.ok(body.image.bytes <= body.image.max_bytes);
  });

  test("reports a byte budget refusal and stale revisions instead of returning a sheet", async () => {
    const { owner } = stubOwner({
      timelines: [
        { clip: "a", duration_s: 1, looping: false },
        { clip: "b", duration_s: 2, looping: false },
      ],
    });
    const tool = composeComparison(owner);
    const overBudget = await tool.call(COMPARISON_TOOL, {
      project: "orbit",
      sides: [{ clip: "a" }, { clip: "b" }],
      sample_count: 2,
      image_budget: { max_bytes: 1024 },
    });
    const failure = failureOf(overBudget);
    assert.equal(failure.error.code, "image_budget_exceeded");
    assert.ok(failure.error.bytes > 1024);

    const staleOwner = {
      calls: [],
      async call(name, args) {
        if (name === "animator_inspect") {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ ok: true, revision: 4, summary: { default_skin: "default" } }),
              },
            ],
            isError: false,
          };
        }
        if (name === "animator_analyze") {
          const revision = args.clip === "a" ? 4 : 5;
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  ok: true,
                  revision,
                  summary: { duration_s: 1, looping: false },
                }),
              },
            ],
            isError: false,
          };
        }
        throw new Error("render should not run");
      },
    };
    const staleTool = composeComparison(staleOwner);
    const stale = await staleTool.call(COMPARISON_TOOL, {
      project: "orbit",
      sides: [{ clip: "a" }, { clip: "b" }],
      sample_count: 2,
    });
    const staleFailure = failureOf(stale);
    assert.equal(staleFailure.error.code, "revision_changed");
    assert.match(staleFailure.error.message, /retry the comparison/);
  });

  test("refuses a row label the label font cannot paint", async () => {
    const { calls, owner } = stubOwner({
      timelines: [
        { clip: "walk", duration_s: 1, looping: false },
        { clip: "walk_fixed", duration_s: 1, looping: false },
      ],
    });
    const tool = composeComparison(owner);
    const result = await tool.call(COMPARISON_TOOL, {
      project: "orbit",
      sides: [
        { label: "café", clip: "walk" },
        { label: "after", clip: "walk_fixed" },
      ],
      sample_count: 2,
    });
    const failure = failureOf(result);
    assert.equal(failure.error.code, "invalid_argument");
    assert.match(failure.error.message, /cannot paint/);
    // Nothing was rendered, so no blank chip can reach a caller.
    assert.equal(calls.filter((call) => call.name === "animator_native_preview").length, 0);
  });

  test("rejects malformed arguments through the bounded envelope", async () => {
    const { owner } = stubOwner();
    const tool = composeComparison(owner);
    const result = await tool.call(COMPARISON_TOOL, { project: "orbit", sides: [{ clip: "a" }] });
    const failure = failureOf(result);
    assert.equal(failure.error.code, "invalid_argument");
    assert.match(failure.error.message, /parse arguments/);
    const unknown = await tool.call(COMPARISON_TOOL, {
      sides: [{ clip: "a" }, { clip: "b" }],
      extra: 1,
    });
    assert.match(failureOf(unknown).error.message, /unknown field extra/);
  });
});

test("the additive tool keeps the legacy advertised names untouched", () => {
  const tools = JSON.parse(readFileSync(new URL("../tools.json", import.meta.url), "utf8"));
  const names = tools.map((tool) => tool.name);
  // The whole advertised inventory is compared exactly against the canonical
  // name groups in protocol-tools.mjs, which the standard protocol run also
  // covers. Here the legacy block those groups replaced must still open the
  // list, unchanged and in order.
  assert.deepEqual(names.slice(0, LEGACY_TOOL_NAMES.length), [...LEGACY_TOOL_NAMES]);
  assert.deepEqual(COMPARISON_TOOL_NAMES, ["animator_compare"]);
  assert.equal(names[names.indexOf("animator_storyboard") + 1], "animator_compare");
  assert.deepEqual(PROJECT_TOOL_NAMES, ["animator_project"]);
  assert.equal(names[names.indexOf("animator_compare") + 1], "animator_project");
  assert.equal(names[names.indexOf("animator_project") + 1], "animator_assets");
  for (const name of LEGACY_TOOL_NAMES) {
    assert.ok(names.includes(name), `${name} stays advertised`);
  }
  const schema = tools.find((tool) => tool.name === "animator_compare").inputSchema;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["sides"]);
  assert.equal(schema.properties.sides.minItems, 2);
  assert.equal(schema.properties.sides.maxItems, 2);
});
