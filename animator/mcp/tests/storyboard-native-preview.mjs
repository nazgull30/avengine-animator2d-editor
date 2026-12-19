// End-to-end storyboard receipts over the real native preview sidecar.
//
// Unlike `standalone-storyboard.mjs`, nothing here is stubbed: the private
// document store opens the committed Orbit project, `animator_native_preview`
// spawns the prebuilt Rust sidecar and renders the sheet through wgpu, and
// every capture check is a decoded-PNG text metric written under `runs/`.
//
// Coverage:
//
//   1. one budgeted sheet: decoded size equals the fitted layout, the encoded
//      bytes stay inside `image_budget.max_bytes`, and every cell is distinct;
//   2. a stable camera: the same times in another column layout produce the
//      same cells, while a single-cell render fits its own camera and does not
//      reproduce a cell of the shared sheet;
//   3. the frame map matches the sheet: row-major cells, 24 fps frame numbers,
//      readable labels and timestamps, and the measured interval marking;
//   4. a one-sample request is one labelled cell;
//   5. the revision-bound handle replays without a second sidecar spawn, is
//      stale after an edit and expires after its lifetime;
//   6. the byte budget refuses an oversized render with its measured size and
//      a budget above the transport ceiling is refused before rendering.
//
//   node --test animator/mcp/tests/storyboard-native-preview.mjs
//
// The sidecar is not built here; without it the run reports that gap.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { decodePng, paintMetrics } from "../../editor/tests/png-metrics.mjs";
import { contrastRatio, readLabelText } from "../image-labels.mjs";
import { composeNativePreview } from "../native-preview.mjs";
import { createStandalone } from "../standalone.mjs";
import { composeStoryboard, STORYBOARD_TOOL, TIMELINE_FPS } from "../storyboard.mjs";
import { composeTargets } from "../server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const examplesRoot = join(root, "examples");
const sidecar =
  process.env.AVENGINE_ANIMATOR_NATIVE_PREVIEW ??
  join(root, "runs/target/debug/avengine-animator-native-preview");
const captureDir = join(root, "runs/storyboard-native");
const SIDECAR_TTL_MS = 1_000;

try {
  await access(sidecar);
} catch {
  console.log(`skip: the native preview sidecar is not built at ${sidecar}`);
  console.log(
    'build it with: CARGO_TARGET_DIR="$PWD/runs/target" cargo build --offline ' +
      "--manifest-path consumers/native-preview/Cargo.toml",
  );
  process.exit(0);
}

const document = await readFile(join(examplesRoot, "orbit/animator.ron"), "utf8");
const textBytes = (result) => Buffer.byteLength(result.content[0].text, "utf8");
const bodyOf = (result) => JSON.parse(result.content[0].text);
const imageOf = (result) => result.content.find((item) => item?.type === "image");
const digest = (pixels) => createHash("sha256").update(pixels).digest("hex").slice(0, 16);

/** Cell-local pixel hash and painted metrics for one row-major sheet. */
function cells(image, layout) {
  const out = [];
  for (let index = 0; index < layout.columns * layout.rows; index += 1) {
    const column = index % layout.columns;
    const row = Math.floor(index / layout.columns);
    out.push(cellOf(image, layout, column, row));
  }
  return out;
}

function cellOf(image, layout, column, row) {
  const { width, height, pixels } = image;
  const cellWidth = layout.cell_width;
  const cellHeight = layout.cell_height;
  const band = layout.caption_height ?? 0;
  const rgba = Buffer.alloc(cellWidth * cellHeight * 4);
  for (let y = 0; y < cellHeight; y += 1) {
    const from = ((row * (cellHeight + band) + y) * width + column * cellWidth) * 4;
    pixels.copy(rgba, y * cellWidth * 4, from, from + cellWidth * 4);
  }
  return {
    hash: digest(rgba),
    paint: paintMetrics({ width: cellWidth, height: cellHeight, pixels: rgba }),
  };
}

/** One row-major cell rectangle of a labelled sheet, caption band included. */
function rect(layout, index) {
  return {
    x: (index % layout.columns) * layout.cell_width,
    y: Math.floor(index / layout.columns) * (layout.cell_height + layout.caption_height),
    width: layout.cell_width,
    height: layout.cell_height + layout.caption_height,
  };
}

/** Read one rectangle out of a decoded RGBA image. */
function region(image, box) {
  const pixels = Buffer.alloc(box.width * box.height * 4);
  for (let y = 0; y < box.height; y += 1) {
    const from = ((box.y + y) * image.width + box.x) * 4;
    image.pixels.copy(pixels, y * box.width * 4, from, from + box.width * 4);
  }
  return { width: box.width, height: box.height, pixels };
}

/** Everything one storyboard answer measured, kept as text only. */
function receipt(result, layout) {
  const image = imageOf(result);
  return {
    text_bytes: textBytes(result),
    base64_bytes: image.data.length,
    image_bytes: Buffer.from(image.data, "base64").length,
    decoded: decodePng(Buffer.from(image.data, "base64")),
    layout,
  };
}

describe("storyboard over the native preview sidecar", () => {
  let store;
  let tool;
  let sidecarSpawns = 0;
  let metadataCalls = [];
  let snapshotBytes = 0;

  before(async () => {
    store = composeTargets(await createStandalone());
    const opened = await store.call("animator_open", { content: document });
    assert.equal(opened.isError, false, opened.content[0].text);
    const owner = composeNativePreview(store, {
      mode: "standalone",
      env: {
        AVENGINE_ANIMATOR_NATIVE_PREVIEW: sidecar,
        AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: examplesRoot,
      },
    });
    tool = composeStoryboard(
      {
        async call(name, args) {
          const started = performance.now();
          const result = await owner.call(name, args);
          const elapsed = performance.now() - started;
          if (name === "animator_native_preview") sidecarSpawns += 1;
          else if (name !== STORYBOARD_TOOL) {
            metadataCalls.push({ name, elapsed_ms: elapsed, text_bytes: textBytes(result) });
          }
          return result;
        },
        close: (...closeArgs) => owner.close(...closeArgs),
      },
      { mode: "standalone", ttlMs: SIDECAR_TTL_MS },
    );
    const snapshot = await store.call("animator_inspect", { mode: "snapshot" });
    snapshotBytes = textBytes(snapshot);
    await mkdir(captureDir, { recursive: true });
  });

  after(async () => {
    await tool.close();
  });

  test("one budgeted sheet renders distinct cells inside its limits", async () => {
    const budget = { max_pixels: 400_000, max_bytes: 300_000 };
    const before = { spawns: sidecarSpawns, discovery: metadataCalls.length };
    const result = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      sample_count: 4,
      image_budget: budget,
    });
    assert.equal(result.isError, false, result.content[0].text);
    const body = bodyOf(result);
    const layout = body.layout;
    const measured = receipt(result, layout);
    assert.equal(measured.decoded.width, layout.width);
    assert.equal(measured.decoded.height, layout.height);
    assert.ok(layout.pixels <= budget.max_pixels, `${layout.pixels} over the pixel budget`);
    assert.ok(measured.image_bytes <= budget.max_bytes, `${measured.image_bytes} over the byte budget`);
    assert.equal(body.image.bytes, measured.image_bytes);
    assert.equal(body.image.local_only, true);
    const measuredCells = cells(measured.decoded, layout);
    const hashes = new Set(measuredCells.map((cell) => cell.hash));
    assert.equal(hashes.size, measuredCells.length, "two cells rendered the same pixels");
    for (const cell of measuredCells) {
      assert.ok(cell.paint.coverage > 0, "a cell painted nothing");
    }
    body.frames.forEach((frame, index) => {
      const artworkTop = frame.cell.row * (layout.cell_height + layout.caption_height);
      assert.equal(frame.label_chip.y, artworkTop + layout.cell_height);
      assert.equal(frame.label_chip.height, layout.caption_height);
      assert.ok(
        measuredCells[index].paint.bbox[3] >= layout.cell_height - 16,
        `${index} lost the feet row of its artwork`
      );
      assert.ok(
        frame.label_chip.y > artworkTop + measuredCells[index].paint.bbox[3],
        `${index} label reaches into the artwork`
      );
    });
    assert.equal(sidecarSpawns - before.spawns, 1, "one sheet is one sidecar render");
    const discovery = metadataCalls.slice(before.discovery);
    assert.deepEqual(
      discovery.map((call) => call.name),
      ["animator_inspect", "animator_analyze"],
    );
    assert.deepEqual(body.discovery, ["animator_inspect", "animator_analyze"]);
    assert.equal(body.loop_end, true);
    assert.deepEqual(
      body.frames.map((frame) => frame.time_s),
      [0, 0.5, 1, 1.5],
    );
    const discoveryBytes = discovery.reduce((total, call) => total + call.text_bytes, 0);
    assert.ok(
      discoveryBytes < snapshotBytes,
      `discovery cost ${discoveryBytes} B, a snapshot costs ${snapshotBytes} B`,
    );
    const receiptFile = {
      clip: body.clip,
      revision: body.revision,
      layout,
      labels: body.labels,
      image: body.image,
      text_bytes: measured.text_bytes,
      base64_bytes: measured.base64_bytes,
      cell_hashes: measuredCells.map((cell) => cell.hash),
      discovery: discovery.map((call) => ({
        name: call.name,
        elapsed_ms: Number(call.elapsed_ms.toFixed(1)),
        text_bytes: call.text_bytes,
      })),
      snapshot_bytes: snapshotBytes,
      frames: body.frames,
    };
    await writeFile(join(captureDir, "sheet.png"), Buffer.from(imageOf(result).data, "base64"));
    await writeFile(join(captureDir, "receipt.json"), JSON.stringify(receiptFile, null, 2));
    console.log(
      `sheet: ${layout.width}x${layout.height}, ${layout.columns}x${layout.rows} cells at ` +
        `${layout.cell_width}px, ${measured.image_bytes} B PNG, ${measured.text_bytes} B text, ` +
        `discovery ${discoveryBytes} B (${discovery.map((call) => `${call.name} ${call.elapsed_ms.toFixed(1)}ms`).join(", ")})`,
    );
  });

  test("the fitted camera is shared across every cell", async () => {
    const times = [0, 0.5, 1, 1.5];
    const four = bodyOf(
      await tool.call(STORYBOARD_TOOL, {
        project: "orbit",
        clip: "wave",
        times_s: times,
        layout: { columns: 4, cell_width: 192, cell_height: 192 },
      }),
    );
    const twoResult = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      times_s: times,
      layout: { columns: 2, cell_width: 192, cell_height: 192 },
    });
    const two = bodyOf(twoResult);
    assert.equal(four.layout.columns, 4);
    assert.equal(two.layout.columns, 2);
    const fourResult = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      times_s: times,
      layout: { columns: 4, cell_width: 192, cell_height: 192 },
    });
    const fourCells = cells(decodePng(Buffer.from(imageOf(fourResult).data, "base64")), four.layout);
    // The same times in another column layout keep every cell's pixels, so the
    // camera is a property of the sampled set rather than of a cell.
    const twoCells = cells(decodePng(Buffer.from(imageOf(twoResult).data, "base64")), two.layout);
    assert.deepEqual(
      fourCells.map((cell) => cell.hash),
      twoCells.map((cell) => cell.hash),
    );
    // A single-cell render fits the camera to one pose, so it must not match
    // the shared sheet cell; a per-cell refit inside a sheet would have matched.
    const single = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      times_s: [0.5],
      layout: { cell_width: 192, cell_height: 192 },
    });
    const singleBody = bodyOf(single);
    const singleCell = cells(
      decodePng(Buffer.from(imageOf(single).data, "base64")),
      singleBody.layout,
    )[0];
    assert.notEqual(singleCell.hash, fourCells[1].hash);
    console.log(
      `camera: 4x192 and 2x192 cells match, single-cell fit differs (${fourCells[1].hash} != ${singleCell.hash})`,
    );
  });

  test("the frame map names every cell and marks irregular intervals", async () => {
    const result = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      times_s: [0, 0.1, 1.0],
    });
    const body = bodyOf(result);
    assert.equal(body.sampling, "explicit");
    assert.equal(body.regular, false);
    assert.deepEqual(body.irregular, [
      { from_s: 0, to_s: 0.1, gap_s: 0.1 },
      { from_s: 0.1, to_s: 1, gap_s: 0.9 },
    ]);
    assert.deepEqual(
      body.frames.map((frame) => frame.cell),
      [
        { column: 0, row: 0 },
        { column: 1, row: 0 },
        { column: 2, row: 0 },
      ],
    );
    for (const frame of body.frames) {
      assert.equal(frame.frame, Math.round(frame.time_s * TIMELINE_FPS));
      assert.equal(frame.label, `#${frame.frame} ${frame.time_s.toFixed(3)}s`);
      assert.match(frame.label, /^#\d+ \d\.\d{3}s$/);
    }
    assert.deepEqual(
      body.frames.map((frame) => frame.label),
      ["#0 0.000s", "#2 0.100s", "#24 1.000s"],
    );
    assert.equal(body.frames[1].irregular, true);
    assert.equal(body.frames[2].irregular, true);
    assert.equal(body.frames[0].irregular, undefined);
    const image = decodePng(Buffer.from(imageOf(result).data, "base64"));
    assert.equal(image.width, body.layout.width);
    assert.equal(image.height, body.layout.height);
    // The label text is read back out of the returned pixels, so the sheet is
    // asserted to carry the frame map rather than only reporting it.
    const read = readLabelText(image, {
      layout: body.layout,
      geometry: body.labels.geometry,
      chips: body.frames.map((frame) => frame.label_chip),
    });
    assert.deepEqual(read, [
      ["#0", "0.000s"],
      ["#2!", "0.100s"],
      ["#24!", "1.000s"],
    ]);
    assert.deepEqual(read, body.frames.map((frame) => frame.label_lines));
    assert.ok(contrastRatio(body.labels.ink, body.labels.chip_color) >= 7);
    await writeFile(join(captureDir, "sheet-frame-map.png"), Buffer.from(imageOf(result).data, "base64"));
    console.log(`frame map: ${body.frames.map((frame) => frame.label).join(" | ")}`);
    console.log(
      `labels read from pixels: ${read.map((pair) => pair.join(" ")).join(" | ")}, ` +
        `contrast ${body.labels.contrast}:1 at scale ${body.labels.scale}`,
    );
  });

  test("a tight byte budget still returns one labelled sheet", async () => {
    // The smallest accepted sheet: one 64px cell, so the label chip has to fit
    // the cell the layout already allows rather than growing the image.
    const narrow = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      times_s: [0.5],
      layout: { cell_width: 64, cell_height: 64 },
    });
    const narrowBody = bodyOf(narrow);
    assert.equal(narrow.isError, false, narrow.content[0].text);
    assert.deepEqual(narrowBody.layout.cell_width, 64);
    const narrowImage = decodePng(Buffer.from(imageOf(narrow).data, "base64"));
    const narrowRead = readLabelText(narrowImage, {
      layout: narrowBody.layout,
      geometry: narrowBody.labels.geometry,
      chips: narrowBody.frames.map((frame) => frame.label_chip),
    });
    assert.deepEqual(narrowRead, [["#12", "0.500s"]]);
    const measured = Buffer.from(imageOf(narrow).data, "base64").length;
    assert.equal(narrowBody.image.bytes, measured);
    const tight = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      times_s: [0.5],
      layout: { cell_width: 64, cell_height: 64 },
      image_budget: { max_bytes: measured + 64, max_pixels: narrowBody.layout.pixels },
    });
    assert.equal(tight.isError, false, tight.content[0].text);
    assert.equal(bodyOf(tight).image.labels_painted, true);
    const refused = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      times_s: [0.5],
      layout: { cell_width: 64, cell_height: 64 },
      image_budget: { max_bytes: measured - 1, max_pixels: narrowBody.layout.pixels },
    });
    assert.equal(refused.isError, true);
    assert.equal(bodyOf(refused).error.code, "image_budget_exceeded");
    await writeFile(join(captureDir, "sheet-tight.png"), Buffer.from(imageOf(tight).data, "base64"));
    console.log(
      `tight budget: 64px labelled cell ${measured} B, accepted at ${measured + 64} B, refused at ${measured - 1} B, text ` +
        narrowRead.map((pair) => pair.join(" ")).join(" | "),
    );
  });

  test("a one-sample request renders exactly one labelled cell", async () => {
    const result = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      times_s: [0.75],
    });
    const body = bodyOf(result);
    assert.equal(body.sample_count, 1);
    assert.equal(body.layout.columns, 1);
    assert.equal(body.layout.rows, 1);
    assert.equal(body.frames.length, 1);
    const [frame] = body.frames;
    assert.deepEqual(frame.cell, { column: 0, row: 0 });
    assert.equal(frame.frame, 18);
    assert.equal(frame.time_s, 0.75);
    assert.equal(frame.label, "#18 0.750s");
    assert.deepEqual(frame.label_lines, ["#18", "0.750s"]);
    const image = decodePng(Buffer.from(imageOf(result).data, "base64"));
    assert.equal(image.width, body.layout.width);
    assert.equal(image.height, body.layout.height);
    assert.equal(body.layout.caption_height > 0, true);
  });

  test("detail requests crop, poses and onion skin from the stored capture", async () => {
    // One real sheet over the Orbit wave clip, then three details served from
    // the pixels it already rendered: no sidecar spawn, one bounded read.
    const sheetResult = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      times_s: [0, 0.5, 1, 1.5],
      layout: { columns: 4, cell_width: 192, cell_height: 192 },
    });
    assert.equal(sheetResult.isError, false, sheetResult.content[0].text);
    const sheetBody = bodyOf(sheetResult);
    const layout = sheetBody.layout;
    const sheetImage = decodePng(Buffer.from(imageOf(sheetResult).data, "base64"));
    const spawns = sidecarSpawns;
    const cropResult = await tool.call(STORYBOARD_TOOL, {
      handle: sheetBody.handle,
      detail: { kind: "crop", cell: 1 },
    });
    assert.equal(cropResult.isError, false, cropResult.content[0].text);
    const crop = bodyOf(cropResult);
    assert.equal(crop.cached, true);
    assert.equal(crop.reused_capture, true);
    assert.deepEqual(crop.discovery, ["animator_inspect"]);
    assert.deepEqual(crop.cells, [1]);
    assert.equal(crop.frames[0].time_s, 0.5);
    assert.equal(crop.frames[0].frame, 12);
    assert.equal(crop.frames[0].label, "#12 0.500s");
    const cropImage = decodePng(Buffer.from(imageOf(cropResult).data, "base64"));
    assert.equal(cropImage.width, layout.cell_width);
    assert.equal(cropImage.height, layout.cell_height + layout.caption_height);
    const stored = region(sheetImage, crop.crop);
    assert.deepEqual(crop.crop, rect(layout, 1));
    assert.ok(cropImage.pixels.equals(stored.pixels), "the crop is not the stored cell");
    assert.equal(paintMetrics(stored).coverage > 0, true, "the cropped cell painted nothing");

    const posesResult = await tool.call(STORYBOARD_TOOL, {
      handle: sheetBody.handle,
      detail: { kind: "poses", cell: 1 },
    });
    assert.equal(posesResult.isError, false, posesResult.content[0].text);
    const poses = bodyOf(posesResult);
    assert.deepEqual(poses.cells, [0, 1, 2]);
    assert.equal(poses.center, 1);
    const stripImage = decodePng(Buffer.from(imageOf(posesResult).data, "base64"));
    assert.equal(stripImage.width, 3 * layout.cell_width);
    for (const [position, index] of poses.cells.entries()) {
      const expected = region(sheetImage, rect(layout, index));
      const actual = region(stripImage, {
        x: position * layout.cell_width,
        y: 0,
        width: layout.cell_width,
        height: layout.cell_height + layout.caption_height,
      });
      assert.ok(actual.pixels.equals(expected.pixels), `cell ${index} moved in the strip`);
    }

    const onionResult = await tool.call(STORYBOARD_TOOL, {
      handle: sheetBody.handle,
      detail: { kind: "onion", cell: 1 },
    });
    assert.equal(onionResult.isError, false, onionResult.content[0].text);
    const onion = bodyOf(onionResult);
    assert.deepEqual(onion.ghosts.map((ghost) => ghost.index), [0, 2]);
    const onionImage = decodePng(Buffer.from(imageOf(onionResult).data, "base64"));
    assert.equal(onionImage.width, layout.cell_width);
    assert.notDeepEqual(onionImage.pixels, stored.pixels, "the onion skin is the bare anchor cell");
    assert.equal(paintMetrics(onionImage).coverage > 0, true);
    assert.equal(sidecarSpawns, spawns, "a detail request spawned the sidecar");

    await writeFile(join(captureDir, "detail-crop.png"), Buffer.from(imageOf(cropResult).data, "base64"));
    await writeFile(join(captureDir, "detail-poses.png"), Buffer.from(imageOf(posesResult).data, "base64"));
    await writeFile(join(captureDir, "detail-onion.png"), Buffer.from(imageOf(onionResult).data, "base64"));
    await writeFile(
      join(captureDir, "detail-receipt.json"),
      JSON.stringify(
        {
          handle: sheetBody.handle,
          layout: crop.layout,
          crop: { ...crop.detail, crop: crop.crop, cells: crop.cells, frames: crop.frames, image: crop.image },
          poses: { center: poses.center, cells: poses.cells, image: poses.image },
          onion: { ghosts: onion.ghosts, tint: onion.tint, image: onion.image },
          sidecar_spawns: spawns,
        },
        null,
        2,
      ),
    );
    console.log(
      `detail: crop 192px cell ${crop.image.bytes} B, poses ${stripImage.width}px ${poses.image.bytes} B, ` +
        `onion ${onion.ghosts.length} ghosts ${onion.image.bytes} B, ${spawns} sidecar spawns`
    );
  });

  test("the handle replays, goes stale and expires", async () => {
    const first = bodyOf(
      await tool.call(STORYBOARD_TOOL, {
        project: "orbit",
        clip: "wave",
        times_s: [0, 1],
      }),
    );
    const spawns = sidecarSpawns;
    const replay = await tool.call(STORYBOARD_TOOL, { handle: first.handle });
    const replayBody = bodyOf(replay);
    assert.equal(replay.isError, false, replay.content[0].text);
    assert.equal(replayBody.cached, true);
    assert.deepEqual(replayBody.frames, first.frames);
    assert.deepEqual(replayBody.layout, first.layout);
    assert.equal(sidecarSpawns, spawns, "a replay rendered again");
    const edit = await store.call("animator_apply", {
      base_revision: first.revision,
      command: {
        type: "set_keyframe",
        clip: "wave",
        node: "forearm.R",
        channel: "rotation",
        time_s: 0.5,
        value: 0.25,
        interpolation: { mode: "linear" },
      },
    });
    assert.equal(edit.isError, false, edit.content[0].text);
    const stale = await tool.call(STORYBOARD_TOOL, { handle: first.handle });
    assert.equal(stale.isError, true);
    assert.equal(bodyOf(stale).error.code, "handle_stale");
    await new Promise((done) => setTimeout(done, SIDECAR_TTL_MS + 100));
    const expired = await tool.call(STORYBOARD_TOOL, { handle: first.handle });
    assert.equal(bodyOf(expired).error.code, "handle_expired");
    const unknown = await tool.call(STORYBOARD_TOOL, { handle: "sb-9-deadbeef" });
    assert.equal(bodyOf(unknown).error.code, "handle_expired");
    console.log(`handle: replay ${first.handle}, stale and expired refused`);
  });

  test("an oversized render and an oversized budget are refused", async () => {
    const small = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      times_s: [0, 1],
      image_budget: { max_bytes: 1024 },
    });
    assert.equal(small.isError, true);
    const failure = bodyOf(small);
    assert.equal(failure.error.code, "image_budget_exceeded");
    assert.equal(failure.error.max_bytes, 1024);
    assert.ok(failure.error.bytes > 1024, `${failure.error.bytes} did not exceed 1024`);
    const tooBig = await tool.call(STORYBOARD_TOOL, {
      project: "orbit",
      clip: "wave",
      times_s: [0, 1],
      image_budget: { max_bytes: 8_000_000 },
    });
    assert.equal(tooBig.isError, true);
    assert.match(bodyOf(tooBig).error.message, /max_bytes must not exceed 4718592/);
    console.log(
      `budget: refused ${failure.error.bytes} B over 1024, and 8000000 B above the transport ceiling`,
    );
  });
});
