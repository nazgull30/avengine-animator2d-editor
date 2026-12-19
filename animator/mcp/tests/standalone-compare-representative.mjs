// Aligned before/after comparison of one representative plan, end to end.
//
// Nothing here is stubbed. The private store opens the committed Orbit project,
// one `replace_document` batch adds a scratch copy of the `wave` clip whose
// rotation keys are visibly edited, `animator_storyboard` in
// `mode: "representative"` plans the review frames from the real motion summary
// and aggregated report, and `animator_compare` renders those exact times on
// both rows through the prebuilt Rust sidecar and wgpu.
//
// Coverage:
//
//   1. alignment: the comparison columns are the plan's own selected times, in
//      the plan's order, on both rows, and they are not silently re-spaced or
//      truncated into a uniform grid;
//   2. even context: every evenly timed context cell the representative plan
//      reserved survives into the sheet, so a peak-sampled pair still shows the
//      undisturbed baseline between the peaks;
//   3. image budget: a budget tight enough to bind shrinks the sheet instead of
//      exceeding it, and the returned bytes, pixels and decoded PNG agree;
//   4. original state protection: neither read writes the document, the
//      unedited clip's keys survive the batch byte for byte, the committed
//      project file is untouched on disk and one undo restores the file's own
//      clip list;
//   5. real artwork: both rows carry varied pixels rather than a flat
//      placeholder, and the visibly edited row differs from the original in
//      every painted column.
//
// One comparison sheet, its receipt and the plan are written under
// `runs/compare-representative`, so the rendered evidence survives the process.
//
//   node --test animator/mcp/tests/standalone-compare-representative.mjs
//
// The sidecar is not built here; without it the run reports that gap and exits
// zero, matching the other opt-in native preview receipts.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import { COMPARISON_TOOL, composeComparison, comparisonLabelChips } from "../comparison.mjs";
import { decodePng, readLabelText } from "../image-labels.mjs";
import { composeNativePreview } from "../native-preview.mjs";
import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";
import { composeStoryboard, STORYBOARD_TOOL } from "../storyboard.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const examplesRoot = join(root, "examples");
const sidecar =
  process.env.AVENGINE_ANIMATOR_NATIVE_PREVIEW ??
  join(root, "runs/target/debug/avengine-animator-native-preview");
const captureDir = join(root, "runs/compare-representative");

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

const projectFile = join(examplesRoot, "orbit/animator.ron");
const document = await readFile(projectFile, "utf8");
/** The clip the representative plan reviews. */
const BASE_CLIP = "wave";
/** The visibly edited scratch copy of that clip. */
const SCRATCH_CLIP = "wave_scratch";
/** Requested cell budget for the plan and therefore for the sheet's columns. */
const SAMPLE_COUNT = 6;
/** A budget small enough that the sheet has to shrink to honour it. */
const IMAGE_BUDGET = { max_pixels: 500_000, max_bytes: 420_000 };

const bodyOf = (result) => JSON.parse(result.content[0].text);
const imageOf = (result) => result.content.find((item) => item?.type === "image");
const digest = (pixels) => createHash("sha256").update(pixels).digest("hex").slice(0, 16);
const fileDigest = (text) => createHash("sha256").update(text).digest("hex");

/** One artwork cell of the composed sheet, as straight RGBA pixels. */
function cellPixels(image, layout, column, row) {
  const lines = [];
  for (let line = 0; line < layout.cell_height; line += 1) {
    const y = layout.header_height + row * (layout.cell_height + layout.footer_height) + line;
    const from = (y * image.width + column * layout.cell_width) * 4;
    lines.push(image.pixels.subarray(from, from + layout.cell_width * 4));
  }
  return Buffer.concat(lines);
}

/** How many distinct colours and how many opaque pixels a cell carries. */
function artworkStats(pixels) {
  const colours = new Set();
  let opaque = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3];
    if (alpha > 0) {
      opaque += 1;
      colours.add((pixels[index] << 16) | (pixels[index + 1] << 8) | pixels[index + 2]);
    }
  }
  return { colours: colours.size, opaque, total: pixels.length / 4 };
}

/** Read the painted header and footer text back out of a comparison sheet. */
function readPaintedLabels(image, body) {
  const chips = comparisonLabelChips(body.layout);
  return {
    header: readLabelText(image, {
      layout: body.layout,
      geometry: body.labels.header_geometry,
      chips: chips.header,
    }),
    footer: readLabelText(image, {
      layout: body.layout,
      geometry: body.labels.footer_geometry,
      chips: chips.footer,
    }),
  };
}

/**
 * Copy `clip` and scale every rotation key, which is a visible amplitude change
 * without touching the original clip, its timing or any other channel.
 */
function editedScratchClip(clip) {
  const scratch = JSON.parse(JSON.stringify(clip));
  scratch.id = SCRATCH_CLIP;
  scratch.name = "Wave Scratch";
  for (const track of scratch.transform_tracks ?? []) {
    for (const key of track.rotation ?? []) key.value = key.value * 1.9 + 0.35;
  }
  return scratch;
}

describe("representative plan compared before and after one visible edit", () => {
  test("renders the plan's exact times on both rows and protects the original", async () => {
    const before = fileDigest(document);
    const store = composeTargets(await createStandalone());
    const owner = composeNativePreview(store, {
      mode: "standalone",
      env: {
        AVENGINE_ANIMATOR_NATIVE_PREVIEW: sidecar,
        AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: examplesRoot,
      },
    });
    const preview = { call: (name, args) => owner.call(name, args), close: async () => {} };
    const storyboard = composeStoryboard(preview, { mode: "standalone" });
    const comparison = composeComparison(preview, { mode: "standalone" });
    try {
      const opened = await store.call("animator_open", { content: document });
      assert.equal(opened.isError, false, opened.content[0].text);
      assert.equal(bodyOf(opened).revision, 0);

      const exported = bodyOf(await store.call("animator_export", { format: "json" }));
      const baseDocument = JSON.parse(exported.document);
      const baseClip = baseDocument.clips.find((clip) => clip.id === BASE_CLIP);
      assert.ok(baseClip, "the committed project carries the reviewed clip");

      // One batch adds the edited scratch clip and nothing else.
      const scratchDocument = JSON.parse(JSON.stringify(baseDocument));
      scratchDocument.clips.push(editedScratchClip(baseClip));
      const applied = await store.call("animator_apply", {
        base_revision: 0,
        command: { type: "replace_document", document: scratchDocument },
      });
      assert.equal(applied.isError, false, applied.content[0].text);
      const afterEdit = bodyOf(applied).revision;
      assert.equal(afterEdit, 1, "adding the scratch clip is exactly one revision");

      // The plan is read from the unedited clip, so it reviews what a reviewer
      // would have opened first.
      const planResult = await storyboard.call(STORYBOARD_TOOL, {
        project: "orbit",
        clip: BASE_CLIP,
        mode: "representative",
        sample_count: SAMPLE_COUNT,
      });
      const plan = bodyOf(planResult);
      assert.equal(planResult.isError, false, planResult.content[0].text);
      assert.equal(plan.ok, true);
      assert.ok(plan.representative, "the plan reports its selection");
      assert.equal(plan.representative.requested_sample_count, SAMPLE_COUNT);
      assert.ok(plan.frames.length > 0 && plan.frames.length <= SAMPLE_COUNT);
      const contextFrames = plan.frames.filter((frame) => frame.kind === "context");
      const selectedFrames = plan.frames.filter((frame) => frame.kind !== "context");
      assert.ok(contextFrames.length >= 1, "half the budget stays evenly timed context");
      assert.ok(selectedFrames.length >= 1, "the measurements spend the rest on real candidates");
      assert.ok(
        selectedFrames.every((frame) => frame.reason !== "context"),
        "a selected cell names its candidate reason",
      );
      const planTimes = plan.frames.map((frame) => frame.time_s);
      assert.deepEqual([...planTimes].sort((left, right) => left - right), planTimes);

      const result = await comparison.call(COMPARISON_TOOL, {
        project: "orbit",
        sides: [
          { label: "before", clip: BASE_CLIP },
          { label: "after", clip: SCRATCH_CLIP },
        ],
        times_s: planTimes,
        image_budget: IMAGE_BUDGET,
      });
      const body = bodyOf(result);
      assert.equal(result.isError, false, result.content[0].text);
      assert.equal(body.ok, true);
      assert.equal(body.basis, "seconds");
      assert.equal(body.framing, "document", "one camera and one scale serve both rows");
      assert.deepEqual(body.sides.map((side) => side.label), ["before", "after"]);
      assert.deepEqual(body.sides.map((side) => side.clip), [BASE_CLIP, SCRATCH_CLIP]);
      assert.equal(body.sides[0].duration_s, body.sides[1].duration_s);

      // 1. Alignment: the sheet's columns are the plan's times, in plan order.
      assert.equal(body.columns.length, planTimes.length, "no planned frame is dropped");
      for (const [index, column] of body.columns.entries()) {
        assert.equal(column.index, index);
        assert.deepEqual(column.times_s, [planTimes[index], planTimes[index]]);
        assert.equal(column.frame, Math.round(planTimes[index] * 24));
      }
      // A uniformly spaced grid would be a different plan.
      const step = (planTimes.at(-1) - planTimes[0]) / (planTimes.length - 1);
      assert.ok(
        planTimes.some((time, index) => Math.abs(time - (planTimes[0] + index * step)) > 1e-6),
        "the plan's times are irregular, so the comparison keeps the selection",
      );

      // 2. Even context: every context cell the planner reserved is painted.
      for (const frame of contextFrames) {
        const matches = body.columns.filter(
          (column) => Math.abs(column.times_s[0] - frame.time_s) <= 1e-6,
        );
        assert.equal(matches.length, 1, `context time ${frame.time_s} keeps exactly one column`);
      }
      const paintedLabels = readPaintedLabels(
        decodePng(Buffer.from(imageOf(result).data, "base64")),
        body,
      );
      assert.deepEqual(paintedLabels.header, body.labels.header_texts);
      assert.deepEqual(paintedLabels.footer, body.labels.rows_text);
      assert.deepEqual(paintedLabels.footer.map((lines) => lines[0]), ["before", "after"]);

      // 3. Image budget: the tight budget binds, and bytes, pixels and the
      // decoded PNG agree with each other.
      const png = Buffer.from(imageOf(result).data, "base64");
      const image = decodePng(png);
      assert.equal(image.width, body.layout.width);
      assert.equal(image.height, body.layout.height);
      assert.equal(png.length, body.image.bytes);
      assert.ok(body.layout.pixels <= IMAGE_BUDGET.max_pixels);
      assert.ok(body.image.bytes <= IMAGE_BUDGET.max_bytes);
      assert.ok(
        body.layout.cell_width < 256,
        "the sheet shrank into the budget instead of growing past it",
      );

      // 4. Original state protection: reads never write, the unedited clip is
      // unchanged and the committed file on disk is byte identical.
      assert.equal(body.revision, afterEdit, "the comparison is read-only");
      assert.equal(plan.revision, afterEdit, "so is the storyboard plan");
      const reexported = JSON.parse(
        bodyOf(await store.call("animator_export", { format: "json" })).document,
      );
      assert.deepEqual(
        reexported.clips.find((clip) => clip.id === BASE_CLIP),
        baseClip,
        "the original clip's keys survive the scratch edit",
      );
      assert.equal(
        bodyOf(await store.call("animator_inspect", { mode: "summary" })).revision,
        afterEdit,
        "diagnostics leave the revision alone",
      );
      assert.equal(fileDigest(await readFile(projectFile, "utf8")), before);

      // 5. Real artwork: neither row is a flat placeholder, and the edited row
      // differs from the original in every column.
      const rows = [0, 1];
      const stats = rows.map((row) =>
        body.columns.map((_, column) =>
          artworkStats(cellPixels(image, body.layout, column, row)),
        ),
      );
      for (const row of rows) {
        for (const [column, cell] of stats[row].entries()) {
          assert.ok(
            cell.opaque > cell.total / 10,
            `row ${row} column ${column} paints artwork instead of an empty cell`
          );
          assert.ok(
            cell.colours > 64,
            `row ${row} column ${column} draws real shapes, not one flat colour`
          );
        }
      }
      for (let column = 0; column < body.columns.length; column += 1) {
        assert.notEqual(
          digest(cellPixels(image, body.layout, column, 0)),
          digest(cellPixels(image, body.layout, column, 1)),
          `column ${column} shows the visible edit`,
        );
      }

      await mkdir(captureDir, { recursive: true });
      const name = "orbit-wave-before-vs-scratch";
      await writeFile(join(captureDir, `${name}.png`), png);
      await writeFile(
        join(captureDir, `${name}.json`),
        `${JSON.stringify({ ...body, capture: `${name}.png`, plan: plan.frames }, null, 2)}\n`,
      );
      const note = [
        "# Representative before/after comparison",
        "",
        `project: orbit  clip: ${BASE_CLIP} -> ${SCRATCH_CLIP} (rotation amplitude x1.9 + 0.35 rad)`,
        `capture: ${name}.png  bytes: ${body.image.bytes}  pixels: ${body.layout.pixels}`,
        `framing: ${body.framing}  basis: ${body.basis}  columns: ${body.columns.length}`,
        "",
        "| column | time_s | kind | reason | before digest | after digest |",
        "| --- | --- | --- | --- | --- | --- |",
        ...body.columns.map((column, index) => {
          const frame = plan.frames[index];
          return `| ${index} | ${column.times_s[0]} | ${frame?.kind ?? "-"} | ${frame?.reason ?? "-"} | ${digest(
            cellPixels(image, body.layout, index, 0),
          )} | ${digest(cellPixels(image, body.layout, index, 1))} |`;
        }),
        "",
      ].join("\n");
      await writeFile(join(captureDir, `${name}.md`), note);

      // One undo restores the committed clip list, and the reviewed clip's keys
      // are still the file's own.
      const undone = await store.call("animator_undo", { base_revision: afterEdit });
      assert.equal(undone.isError, false, undone.content[0].text);
      const summary = bodyOf(await store.call("animator_inspect", { mode: "summary" }));
      assert.deepEqual(summary.summary.clip_ids, baseDocument.clips.map((clip) => clip.id));
      const restored = JSON.parse(
        bodyOf(await store.call("animator_export", { format: "json" })).document,
      );
      assert.deepEqual(restored.clips, baseDocument.clips);
      assert.equal(fileDigest(await readFile(projectFile, "utf8")), before);
    } finally {
      await comparison.close();
      await owner.close();
    }
  });
});
