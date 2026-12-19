// End-to-end independent review: metrics, real renders, repair and rollback.
//
//   node --test reference/review-e2e.test.mjs
//
// Unlike `review.test.mjs`, this check is not text-only. It drives the same
// composed standalone tool stack the MCP server builds, opens one committed
// document into a private session, authors a scratch animation there (a
// duplicated clip, a deliberate foot slide, an intentional 0.08 s accent),
// then requires the native preview sidecar to render the sheet and the
// comparison. Every artifact is written under `runs/visual-review/e2e/` so the
// renders survive the process.
//
//   sheet.png     the sheet planned from the triage, rendered
//   detail.png    an onion detail copied out of that capture
//   compare.png   "before" and the accepted repair at matching times
//   receipt.md    the compact page a reviewer reads next to the images
//   receipt.json  the same measurements, machine-readable
//   filenames.txt only the PNG names, for a vision-only reader
//   scratch/      the base document and the mutations applied in session
//
// Coverage:
//
//   1. the scratch animation measures both a deliberate defect and an accent
//      the report declares intentional, and the accent is never a defect;
//   2. the planned sheet spends its cells on the ambiguous accent and never on
//      the defect time, and the render really decodes to the reported layout;
//   3. the detail is answered from the stored capture, not a second render;
//   4. the bounded repair accepts the drift step, keeps the declared exception
//      out of its counts, and leaves the accent keys untouched;
//   5. `restore: "always"` with a checkpoint puts the pre-repair document back
//      exactly, so a rejected direction leaves nothing behind;
//   6. the comparison renders both sides at matching times, and the receipt,
//      its JSON and the names-only list agree with the files on disk.
//
// The sidecar is not built here; without it the run reports that gap and exits
// zero, matching the other opt-in native receipts.

import assert from "node:assert/strict";
import { access, mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { decodePng } from "../animator/mcp/image-labels.mjs";
import { CONTACT_NODE, E2E_LIMITS, runReviewE2E, writeArtifacts } from "./review/e2e.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const sidecar =
  process.env.AVENGINE_ANIMATOR_NATIVE_PREVIEW ??
  join(root, "runs/target/debug/avengine-animator-native-preview");
const fixture = join(root, "reference/motion-quality/flawed/animator.ron");
const outDir = join(root, "runs/visual-review/e2e");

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

describe("end-to-end measured visual review", () => {
  let result;
  let written;

  before(async () => {
    await mkdir(outDir, { recursive: true });
    result = await runReviewE2E({ root, sidecar, fixture, log: (line) => console.log(line) });
    written = await writeArtifacts({ outDir, result });
  });

  after(() => {
    if (written) console.log(`wrote ${written.length} artifacts under ${outDir}`);
  });

  test("the scratch measures a deliberate defect beside an intentional accent", () => {
    const { receipt } = result;
    assert.equal(receipt.verdict, "defect", "an unaccepted defect must decide the verdict");
    assert.ok(receipt.findings.defects >= 1, "the planted foot slide was not measured");
    assert.ok(receipt.findings.intentional >= 1, "the authored accent was not declared intentional");
    assert.equal(receipt.accent.intentional_finding_count, receipt.findings.intentional);
    assert.match(receipt.accent.measured, /marked intentional/);
    assert.equal(receipt.accent.smoothness_state, "measured");
    assert.ok(receipt.findings.report_bytes > 0);
  });

  test("the representative sheet lands on the accent and never on the defect", () => {
    const { receipt } = result;
    assert.ok(receipt.sheet.times.length > 0, "the sheet rendered no cell");
    assert.equal(receipt.sheet.sampling, "representative");
    assert.equal(receipt.sheet.range.start_s, 0);
    assert.ok(receipt.sheet.planned.length > 0, "the review planned no cell");
    assert.match(receipt.sheet.handle, /^sb-\d+-[0-9a-f]{8}$/);
    // The planted slide lives in the 0.3..0.9 s contact window, so a sheet
    // confined to the accent interval cannot spend a cell on a defect time.
    assert.ok(receipt.sheet.range.end_s < 0.3, `the sheet range reaches the defect: ${receipt.sheet.range.end_s}`);
    assert.ok(
      receipt.sheet.times.every((time) => time < 0.3),
      `a defect window time reached the sheet: ${receipt.sheet.times.join(", ")}`,
    );
    const sheet = decodePng(result.pngs["sheet.png"]);
    assert.equal(receipt.renders["sheet.png"].width, sheet.width);
    assert.equal(receipt.renders["sheet.png"].height, sheet.height);
    assert.ok(sheet.width > 0 && sheet.height > 0);
    assert.equal(receipt.sheet.cell_px, 192);
  });

  test("the detail is copied from the stored capture instead of rendering again", () => {
    const { receipt } = result;
    assert.ok(receipt.sheet.ghost_count >= 1, "the onion kept no neighbour ghost");
    const detail = decodePng(result.pngs["detail.png"]);
    assert.equal(receipt.renders["detail.png"].width, detail.width);
    assert.equal(receipt.renders["detail.png"].height, detail.height);
    assert.ok(detail.width > 0 && detail.height > 0);
  });

  test("the bounded repair keeps the step and preserves the declared accent", () => {
    const { receipt } = result;
    assert.equal(receipt.repair.stop, "exhausted");
    assert.equal(receipt.repair.accepted, 1);
    assert.equal(receipt.repair.rejected, 0);
    assert.equal(receipt.repair.exception_count, 1);
    assert.equal(receipt.repair.intentional_finding_count, 1);
    const [step] = receipt.repair.steps;
    assert.equal(step.type, "correct_contact_drift");
    assert.equal(step.verdict, "improved");
    assert.equal(step.undone, false);
    assert.equal(step.before.errors, 1);
    assert.equal(step.after.errors, 0);
    assert.ok(receipt.revisions.repaired > receipt.revisions.scratch);
  });

  test("the rollback restores the checkpoint and leaves nothing behind", () => {
    const { receipt } = result;
    assert.ok(receipt.rollback.includes("identical"), "the rollback proof is missing");
    assert.ok(receipt.revisions.rollback > receipt.revisions.repaired);
  });

  test("the comparison renders both sides at matching times", () => {
    const { receipt } = result;
    assert.equal(receipt.comparison.times.length, E2E_LIMITS.compare_columns);
    assert.match(receipt.comparison.sides, /before/);
    assert.match(receipt.comparison.sides, /after/);
    assert.ok(
      receipt.comparison.times.some((time) => time >= 0.3),
      "the comparison never reaches the repaired window",
    );
    assert.ok(receipt.comparison.changed.length > 0, "no node changed between the two clips");
    const compare = decodePng(result.pngs["compare.png"]);
    assert.equal(receipt.renders["compare.png"].width, compare.width);
    assert.equal(receipt.renders["compare.png"].height, compare.height);
    // Two rows of cells plus the label bands, so the composed sheet is taller
    // than one row of artwork.
    assert.ok(compare.height > 192 * 2);
  });

  test("the receipt, its JSON and the names-only list agree with the files", async () => {
    const page = await readFile(join(outDir, "receipt.md"), "utf8");
    const json = JSON.parse(await readFile(join(outDir, "receipt.json"), "utf8"));
    const names = (await readFile(join(outDir, "filenames.txt"), "utf8")).trim().split("\n");
    assert.deepEqual(names, json.files.pngs);
    for (const name of names) assert.match(name, /\.png$/);
    assert.ok(page.length < 4096, `the compact page is ${page.length} B`);
    assert.match(page, /## Repair/);
    assert.match(page, /authored 0.08 s arm accent/);
    assert.match(page, /filenames\.txt/);
    assert.doesNotMatch(page, /\u0000/, "the page holds no image bytes");
    const files = await readdir(outDir);
    for (const name of names) assert.ok(files.includes(name), `${name} was not written`);
    assert.ok(files.includes("receipt.md"));
    assert.ok(files.includes("scratch"));
    for (const name of names) {
      const png = await readFile(join(outDir, name));
      assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${name} is not a PNG`);
    }
    assert.equal(json.comparison.changed, CONTACT_NODE);
    assert.equal(json.comparison.identical_times, json.comparison.times.length - 1);
    assert.deepEqual(json.accent.key_values, [
      { time_s: 0, value: 0 },
      { time_s: 0.08, value: 1.2 },
    ]);
    assert.equal(json.accent.keys_preserved, true);
  });
});
