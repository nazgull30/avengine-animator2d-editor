// Cells, neighbouring poses and onion skins served from one stored sheet.
//
// Coverage:
//
//   1. strict detail arguments: one kind, exactly one selector, the neighbour
//      and byte bounds, and the fields that only crop or only a pose request
//      may carry;
//   2. a crop by cell and by time range returns exactly the stored rectangle,
//      caption band included, and reports the same timing as the sheet;
//   3. a poses strip is the anchor cell plus its temporal neighbours, copied
//      pixel for pixel and ordered by time;
//   4. an onion skin ghosts those neighbours over the anchor in the documented
//      warm and cool tints and opacities;
//   5. every detail request reuses the stored capture: no preview render, one
//      bounded revision read, and the same `handle_stale`/`handle_expired`
//      refusal as a frame-map replay;
//   6. the output stays inside `max_bytes`, a request names at most twelve
//      cells, and a cell, range or run the sheet never captured is refused
//      with its own code.
//
// A stub renderer draws a distinct flat colour per cell, so every copied pixel
// is checked against the sheet the planner returned.
//
// Run with: node --test animator/mcp/tests/standalone-storyboard-detail.mjs

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { decodePng, encodePng } from "../image-labels.mjs";
import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";
import { composeStoryboard, imageBytes, STORYBOARD_TOOL } from "../storyboard.mjs";
import {
  GHOST_ALPHA,
  GHOST_ALPHA_FAR,
  GHOST_TINT_STRENGTH,
  GHOST_TINTS,
  MAX_DETAIL_CELLS,
  parseDetailRequest,
  planDetail,
} from "../storyboard-detail.mjs";

/** One 1 s clip sampled at four explicit times. */
const DOCUMENT = {
  schema_version: 1,
  name: "storyboard_detail",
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
      duration_s: 1.0,
      looping: false,
      transform_tracks: [
        {
          node: "arm",
          rotation: [
            { time_s: 0.0, value: 0.0 },
            { time_s: 0.5, value: 0.4 },
            { time_s: 1.0, value: 0.0 },
          ],
        },
      ],
      events: [],
    },
  ],
};

const TIMES = [0, 0.25, 0.5, 0.75];
const CELL = 64;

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

/** The flat colour one cell carries, unique per sampled index. */
const cellColor = (index) => [40 + index * 30, 80, 160];

/** One artwork sheet: dark frame with a flat colour block per cell. */
function artwork({ columns, cells, cellWidth, cellHeight }) {
  const rows = Math.ceil(cells / columns);
  const width = columns * cellWidth;
  const height = rows * cellHeight;
  const pixels = Buffer.alloc(width * height * 4);
  for (let at = 0; at < pixels.length; at += 4) {
    pixels[at] = 10;
    pixels[at + 1] = 10;
    pixels[at + 2] = 10;
    pixels[at + 3] = 255;
  }
  for (let index = 0; index < cells; index += 1) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const color = cellColor(index);
    for (let y = 10; y < cellHeight - 10; y += 1) {
      for (let x = 10; x < cellWidth - 10; x += 1) {
        // A deterministic ripple keeps every cell's PNG from collapsing into
        // a few flat runs, so the byte budget is measured on real pixels.
        const ripple = (x * 7 + y * 13 + index * 29) % 23;
        const to = ((row * cellHeight + y) * width + column * cellWidth + x) * 4;
        pixels[to] = color[0] + ripple;
        pixels[to + 1] = color[1] - (ripple % 7);
        pixels[to + 2] = color[2] + (ripple % 11);
        pixels[to + 3] = 255;
      }
    }
  }
  return encodePng({ width, height, pixels });
}

function stubRenderer({ revisionOf } = {}) {
  const calls = [];
  const render = async (name, args) => {
    calls.push({ name, args });
    const revision = revisionOf ? await revisionOf() : 0;
    const bytes = artwork({
      columns: args.columns,
      cells: args.times_s.length,
      cellWidth: args.cell_width,
      cellHeight: args.cell_height,
    });
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ ok: true, revision, times_s: args.times_s }),
        },
        { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
      ],
      isError: false,
    };
  };
  return { calls, render };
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
const pngOf = (result) => decodePng(Buffer.from(result.content[1].data, "base64"));

/** One row-major cell rectangle of a labelled sheet. */
function cellRect(layout, index) {
  return {
    x: (index % layout.columns) * layout.cell_width,
    y: Math.floor(index / layout.columns) * (layout.cell_height + layout.caption_height),
    width: layout.cell_width,
    height: layout.cell_height + layout.caption_height,
  };
}

/** Read one rectangle out of a decoded RGBA image. */
function region(image, rect) {
  const pixels = Buffer.alloc(rect.width * rect.height * 4);
  for (let y = 0; y < rect.height; y += 1) {
    const from = ((rect.y + y) * image.width + rect.x) * 4;
    image.pixels.copy(pixels, y * rect.width * 4, from, from + rect.width * 4);
  }
  return { width: rect.width, height: rect.height, pixels };
}

const pixelOf = (image, x, y) => {
  const at = (y * image.width + x) * 4;
  return [...image.pixels.subarray(at, at + 4)];
};

describe("storyboard detail over a stored sheet", () => {
  let store;
  let stub;
  let tool;
  let clock;
  let sheet;
  let sheetImage;

  before(async () => {
    store = composeTargets(await createStandalone());
    const opened = await store.call("animator_open", { content: JSON.stringify(DOCUMENT) });
    assert.equal(opened.isError, false, opened.content[0].text);
    stub = stubRenderer({
      revisionOf: async () => {
        const summary = await store.call("animator_inspect", { mode: "summary" });
        return JSON.parse(summary.content[0].text).revision;
      },
    });
    clock = 1_000;
    tool = composeStoryboard(
      {
        async call(name, args) {
          if (name === "animator_native_preview") return stub.render(name, args);
          return store.call(name, args);
        },
        close: () => store.close(),
      },
      { mode: "standalone", ttlMs: 5_000, now: () => clock },
    );
    const result = await tool.call(STORYBOARD_TOOL, {
      project: "storyboard",
      clip: "wave",
      times_s: TIMES,
      layout: { columns: 2, cell_width: CELL, cell_height: CELL },
    });
    sheet = envelopeOf(result);
    sheetImage = pngOf(result);
  });

  after(async () => {
    await tool.close();
  });

  test("a crop by cell copies exactly that cell of the sheet", async () => {
    const result = await tool.call(STORYBOARD_TOOL, {
      handle: sheet.handle,
      detail: { kind: "crop", cell: 1 },
    });
    const body = envelopeOf(result);
    assert.equal(body.cached, true);
    assert.equal(body.reused_capture, true);
    assert.deepEqual(body.discovery, ["animator_inspect"]);
    assert.equal(body.clip, "wave");
    assert.deepEqual(body.cells, [1]);
    assert.deepEqual(body.frames.map((frame) => frame.time_s), [0.25]);
    assert.equal(body.frames[0].label, "#6 0.250s");
    assert.deepEqual(body.crop, cellRect(sheet.layout, 1));
    const image = pngOf(result);
    assert.equal(image.width, sheet.layout.cell_width);
    assert.equal(image.height, sheet.layout.cell_height + sheet.layout.caption_height);
    assert.ok(
      image.pixels.equals(region(sheetImage, body.crop).pixels),
      "the crop is not the stored cell",
    );
    assert.equal(body.image.bytes, imageBytes(result.content[1].data));
    assert.equal(body.image.labels_painted, true);
  });

  test("a crop by time range copies the captured cells in that range", async () => {
    const result = await tool.call(STORYBOARD_TOOL, {
      handle: sheet.handle,
      detail: { kind: "crop", start_s: 0.49, end_s: 0.76 },
    });
    const body = envelopeOf(result);
    assert.deepEqual(body.cells, [2, 3]);
    assert.deepEqual(
      body.frames.map((frame) => frame.time_s),
      [0.5, 0.75],
    );
    assert.deepEqual(body.crop, {
      x: 0,
      y: sheet.layout.cell_height + sheet.layout.caption_height,
      width: 2 * sheet.layout.cell_width,
      height: sheet.layout.cell_height + sheet.layout.caption_height,
    });
    const image = pngOf(result);
    assert.ok(image.pixels.equals(region(sheetImage, body.crop).pixels));
  });

  test("a poses request strips the anchor and its temporal neighbours", async () => {
    const result = await tool.call(STORYBOARD_TOOL, {
      handle: sheet.handle,
      detail: { kind: "poses", cell: 1 },
    });
    const body = envelopeOf(result);
    assert.deepEqual(body.cells, [0, 1, 2]);
    assert.deepEqual(body.anchor.cell, { column: 1, row: 0 });
    assert.equal(body.anchor.time_s, 0.25);
    assert.equal(body.center, 1);
    assert.equal(body.neighbors, 1);
    assert.equal(body.anchor_snapped_s, 0);
    const image = pngOf(result);
    assert.equal(image.width, 3 * sheet.layout.cell_width);
    assert.equal(image.height, sheet.layout.cell_height + sheet.layout.caption_height);
    for (const [position, index] of body.cells.entries()) {
      const expected = region(sheetImage, cellRect(sheet.layout, index));
      const actual = {
        width: expected.width,
        height: expected.height,
        pixels: Buffer.alloc(expected.pixels.length),
      };
      for (let y = 0; y < expected.height; y += 1) {
        const from = (y * image.width + position * expected.width) * 4;
        image.pixels.copy(actual.pixels, y * expected.width * 4, from, from + expected.width * 4);
      }
      assert.ok(actual.pixels.equals(expected.pixels), `cell ${index} moved in the strip`);
    }
    // A time between two captured cells snaps to the nearer one and says how far.
    const snapped = envelopeOf(
      await tool.call(STORYBOARD_TOOL, {
        handle: sheet.handle,
        detail: { kind: "poses", time_s: 0.4, neighbors: 2 },
      }),
    );
    assert.equal(snapped.anchor.time_s, 0.5);
    assert.equal(snapped.center, 2);
    assert.equal(snapped.anchor_snapped_s, 0.1);
    assert.deepEqual(snapped.cells, [0, 1, 2, 3]);
  });

  test("an onion skin ghosts the neighbours over the anchor cell", async () => {
    const result = await tool.call(STORYBOARD_TOOL, {
      handle: sheet.handle,
      detail: { kind: "onion", cell: 1, max_bytes: 400_000 },
    });
    const body = envelopeOf(result);
    assert.equal(body.detail.kind, "onion");
    assert.deepEqual(body.ghosts.map((ghost) => [ghost.index, ghost.side]), [
      [0, "previous"],
      [2, "next"],
    ]);
    assert.deepEqual(body.tint, { previous: [...GHOST_TINTS.previous], next: [...GHOST_TINTS.next] });
    const image = pngOf(result);
    assert.equal(image.width, sheet.layout.cell_width);
    assert.equal(image.height, sheet.layout.cell_height + sheet.layout.caption_height);
    assert.equal(body.image.bytes, imageBytes(result.content[1].data));
    // Interior pixel: the anchor block with two symmetric ghost overlays.
    const inside = { x: 20, y: 20 };
    const atCell = (index) => {
      const rect = cellRect(sheet.layout, index);
      return pixelOf(sheetImage, rect.x + inside.x, rect.y + inside.y).slice(0, 3);
    };
    const anchor = atCell(1);
    const composed = (base, ghost, tint) => {
      const source = ghost * (1 - GHOST_TINT_STRENGTH) + tint * GHOST_TINT_STRENGTH;
      return Math.round(base * (1 - GHOST_ALPHA) + source * GHOST_ALPHA);
    };
    let expected = anchor.map((channel, index) =>
      composed(channel, atCell(0)[index], GHOST_TINTS.previous[index]),
    );
    expected = expected.map((channel, index) =>
      composed(channel, atCell(2)[index], GHOST_TINTS.next[index]),
    );
    assert.deepEqual(pixelOf(image, inside.x, inside.y).slice(0, 3), expected);
    assert.notDeepEqual(pixelOf(image, inside.x, inside.y).slice(0, 3), anchor);
  });

  test("detail requests reuse the capture instead of rendering again", async () => {
    const renders = stub.calls.length;
    const detail = envelopeOf(
      await tool.call(STORYBOARD_TOOL, {
        handle: sheet.handle,
        detail: { kind: "crop", cells: [0, 1] },
      }),
    );
    assert.equal(stub.calls.length, renders, "a detail request rendered again");
    assert.equal(detail.cached, true);
    assert.equal(detail.handle, sheet.handle);
    assert.equal(detail.revision, sheet.revision);
    assert.equal(detail.expires_at_ms, sheet.expires_at_ms);
    // The plain replay keeps returning the whole frame map unchanged.
    const replay = envelopeOf(await tool.call(STORYBOARD_TOOL, { handle: sheet.handle }));
    assert.deepEqual(replay.frames, sheet.frames);
    assert.deepEqual(replay.layout, sheet.layout);
    assert.equal(replay.cached, true);
    assert.equal(replay.detail, undefined);
    assert.equal(stub.calls.length, renders);
  });

  test("a detail request against an edited document is stale", async () => {
    const first = envelopeOf(
      await tool.call(STORYBOARD_TOOL, {
        project: "storyboard",
        clip: "wave",
        times_s: TIMES,
        layout: { columns: 4, cell_width: CELL, cell_height: CELL },
      }),
    );
    const edit = await store.call("animator_apply", {
      base_revision: first.revision,
      command: {
        type: "set_keyframe",
        clip: "wave",
        node: "arm",
        channel: "rotation",
        time_s: 0.5,
        value: 0.1,
        interpolation: { mode: "linear" },
      },
    });
    assert.equal(edit.isError, false, edit.content[0].text);
    const stale = failureOf(
      await tool.call(STORYBOARD_TOOL, {
        handle: first.handle,
        detail: { kind: "poses", cell: 1 },
      }),
    );
    assert.equal(stale.error.code, "handle_stale");
    assert.ok(stale.error.message.includes(String(first.revision)));
  });

  test("an expired or unknown handle answers handle_expired", async () => {
    const short = envelopeOf(
      await tool.call(STORYBOARD_TOOL, {
        project: "storyboard",
        clip: "wave",
        times_s: TIMES,
        layout: { columns: 4, cell_width: CELL, cell_height: CELL },
      }),
    );
    clock += 5_000;
    const expired = failureOf(
      await tool.call(STORYBOARD_TOOL, {
        handle: short.handle,
        detail: { kind: "crop", cell: 0 },
      }),
    );
    assert.equal(expired.error.code, "handle_expired");
    const unknown = failureOf(
      await tool.call(STORYBOARD_TOOL, {
        handle: "sb-1-deadbeef",
        detail: { kind: "crop", cell: 0 },
      }),
    );
    assert.equal(unknown.error.code, "handle_expired");
  });

  test("out-of-range, uncaptured and non-rectangular requests are refused", async () => {
    const fresh = envelopeOf(
      await tool.call(STORYBOARD_TOOL, {
        project: "storyboard",
        clip: "wave",
        times_s: TIMES,
        layout: { columns: 2, cell_width: 128, cell_height: 128 },
      }),
    );
    const refused = async (value) =>
      failureOf(await tool.call(STORYBOARD_TOOL, { handle: fresh.handle, detail: value }));
    assert.equal((await refused({ kind: "crop", cell: 9 })).error.code, "cell_out_of_range");
    assert.equal((await refused({ kind: "crop", start_s: 5, end_s: 6 })).error.code, "not_captured");
    assert.equal((await refused({ kind: "crop", cells: [0, 2] })).error.code, "cells_not_contiguous");
    assert.equal((await refused({ kind: "crop", cells: [1, 2] })).error.code, "cells_not_contiguous");
    const huge = failureOf(
      await tool.call(STORYBOARD_TOOL, {
        handle: fresh.handle,
        detail: { kind: "crop", cells: [0, 1], max_bytes: 1_024 },
      }),
    );
    assert.equal(huge.error.code, "image_budget_exceeded");
    assert.equal(huge.error.max_bytes, 1_024);
    assert.ok(huge.error.bytes > 1_024);
  });
});

describe("storyboard detail argument validation", () => {
  const invalid = (detail, pattern) => {
    const parsed = parseDetailRequest(detail);
    assert.equal(parsed.ok, false, JSON.stringify(detail));
    assert.match(parsed.message, pattern);
  };

  test("rejects unknown kinds, fields and selector shapes", () => {
    invalid(undefined, /detail must be an object/);
    invalid({ kind: "zoom", cell: 0 }, /kind must be one of/);
    invalid({ kind: "crop", cell: 0, dpi: 2 }, /unknown detail field dpi/);
    invalid({ kind: "crop" }, /exactly one of/);
    invalid({ kind: "crop", cell: 0, time_s: 1 }, /exactly one of/);
    invalid({ kind: "crop", start_s: 1 }, /both start_s and end_s/);
    invalid({ kind: "crop", start_s: 1, end_s: 1 }, /end_s must be greater/);
    invalid({ kind: "crop", cell: -1 }, /cell must be a nonnegative integer/);
    invalid({ kind: "crop", cells: [] }, /1 to 12 cell indices/);
    invalid({ kind: "crop", cells: [0, 0.5] }, /nonnegative integers/);
    invalid({ kind: "crop", cells: [0], neighbors: 1 }, /neighbors applies to poses and onion/);
    invalid({ kind: "poses", cells: [0] }, /poses takes one cell or time_s/);
    invalid({ kind: "onion", start_s: 0, end_s: 1 }, /onion takes one cell or time_s/);
    invalid({ kind: "poses", cell: 0, neighbors: 3 }, /neighbors must be an integer 1\.\.2/);
    invalid({ kind: "poses", cell: 0, max_bytes: 8 }, /max_bytes must be an integer/);
    invalid({ kind: "poses", cell: 0, max_bytes: 8_000_000 }, /max_bytes must be an integer/);
  });

  test("accepts one selector per kind and defaults the neighbour count", () => {
    for (const detail of [
      { kind: "crop", cell: 0 },
      { kind: "crop", cells: [0, 1] },
      { kind: "crop", time_s: 0.5 },
      { kind: "crop", start_s: 0, end_s: 1 },
      { kind: "poses", cell: 0 },
      { kind: "poses", time_s: 0.5, neighbors: 2 },
      { kind: "onion", cell: 3, max_bytes: 200_000 },
    ]) {
      const parsed = parseDetailRequest(detail);
      assert.equal(parsed.ok, true, parsed.message);
    }
    assert.equal(parseDetailRequest({ kind: "poses", cell: 0 }).detail.neighbors, undefined);
    assert.equal(MAX_DETAIL_CELLS, 12);
  });

  test("plans a crop rectangle and a ghost list without pixels", () => {
    const record = {
      layout: { columns: 2, cell_width: 64, cell_height: 64, caption_height: 40, rows: 2 },
      frames: TIMES.map((time, index) => ({ index, time_s: time, frame: Math.round(time * 24) })),
    };
    const crop = planDetail({ kind: "crop", cells: [2, 3] }, record);
    assert.deepEqual(crop.cells, [2, 3]);
    assert.deepEqual(crop.crop, { x: 0, y: 104, width: 128, height: 104 });
    const onion = planDetail({ kind: "onion", cell: 0, neighbors: 2 }, record);
    assert.deepEqual(onion.cells, [0, 1, 2]);
    assert.deepEqual(
      onion.ghosts.map((ghost) => [ghost.index, ghost.side, ghost.alpha]),
      [
        [1, "next", GHOST_ALPHA],
        [2, "next", GHOST_ALPHA_FAR],
      ],
    );
    assert.throws(
      () => planDetail({ kind: "crop", cell: 4 }, record),
      (error) => error.code === "cell_out_of_range",
    );
  });
});
