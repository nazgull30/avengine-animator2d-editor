// Real-artwork review cost checks, skipped when the native sidecar is absent.
//
// `review-cost-real-artwork.mjs` measures the same two methods as the synthetic
// budget suite — one preview per frame and one sheet over eight of those same
// timestamps — but renders the committed Orbit artwork through the production
// native preview sidecar. PNG bytes are therefore the renderer's compression
// of real textures rather than a stub, and the prepared samples are the ones
// the independent Astra review reads.
//
// The suite skips with the build instruction when the sidecar is not built, so
// a clean clone still runs the synthetic budgets. It never calls a model.
//
// Run with: node --test animator/mcp/tests/standalone-review-cost-real.mjs

import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import { REAL_BRIEF, runRealArtworkBenchmark, summarize } from "./review-cost-real-artwork.mjs";

// One measurement per suite: both checks read the same run.
const measured = runRealArtworkBenchmark();

test("real artwork: both methods share timestamps, the sheet saves PNG bytes", async (t) => {
  const result = await measured;
  if (!result.ok) {
    t.skip(result.gap);
    return;
  }
  const { receipt } = result;
  const grid = receipt.brief.grid_times_s;
  const sheet = receipt.brief.sheet_times_s;

  // Both methods see identical timestamps: the sheet's eight are grid frames.
  assert.equal(grid.length, REAL_BRIEF.last_frame - REAL_BRIEF.first_frame + 1);
  assert.equal(sheet.length, REAL_BRIEF.sheet_frames.length);
  for (const [index, frame] of REAL_BRIEF.sheet_frames.entries()) {
    assert.equal(sheet[index], Math.round((frame / REAL_BRIEF.fps) * 1e6) / 1e6);
    assert.ok(grid.includes(sheet[index]), `sheet time ${sheet[index]} is on the frame grid`);
  }

  for (const [id, clip] of Object.entries(receipt.per_clip)) {
    assert.deepEqual(clip.sheet_times_s, sheet, `${id}: every clip uses the shared sheet times`);
    assert.equal(clip.per_frame.calls, grid.length, `${id}: one preview per frame`);
    assert.equal(clip.per_frame.images, grid.length, `${id}: one image per frame`);
    assert.equal(clip.storyboard.calls, 1, `${id}: one sheet call`);
    assert.equal(clip.storyboard.images, 1, `${id}: one sheet image`);
    assert.ok(clip.per_frame.png_bytes > 0 && clip.storyboard.png_bytes > 0, `${id}: real PNG bytes`);
    assert.ok(
      clip.storyboard.png_bytes < clip.per_frame.png_bytes,
      `${id}: the sheet is smaller than one capture per frame`,
    );
    // The plan's own reads are real calls, but they are internal text, not
    // client text, and the receipt keeps them separate.
    assert.ok(clip.storyboard.internal_calls >= 1, `${id}: the plan reads metadata`);
    assert.ok(clip.storyboard.internal_text_bytes > 0, `${id}: internal reads carry text`);
  }

  const { totals, savings } = receipt;
  assert.equal(totals.per_frame.calls, grid.length * receipt.brief.clips.length);
  assert.equal(totals.storyboard.calls, receipt.brief.clips.length);
  assert.ok(savings.png_bytes > 0);
  assert.ok(savings.png_percent >= 80, `PNG savings ${savings.png_percent}%`);
  assert.equal(savings.client_calls, totals.per_frame.calls - totals.storyboard.calls);
  assert.equal(
    savings.text_out_bytes,
    totals.per_frame.text_out_bytes - totals.storyboard.text_out_bytes,
    "client text is reported as measured, not assumed to shrink",
  );
  assert.equal(receipt.provider.provider_calls, 0);
  assert.equal(receipt.provider.billed_tokens, null);
  assert.equal(receipt.estimates.image_tokens, null);

  // The metrics-first review reads one report per clip and renders one bounded
  // sheet only where the triage found an interval to look at.
  const { review, followups } = receipt;
  assert.equal(review.clips, receipt.brief.clips.length);
  assert.equal(review.calls, review.clips + review.planned_sheet_calls);
  assert.ok(review.planned_sheet_calls > 0 && review.planned_sheet_calls <= review.clips);
  assert.equal(review.images, review.planned_sheet_calls);
  assert.ok(review.png_bytes > 0 && review.text_out_bytes > 0);
  for (const [id, clip] of Object.entries(receipt.per_clip)) {
    assert.equal(clip.review.calls, 1 + (clip.review.planned_cells > 0 ? 1 : 0), `${id}: triage then sheet`);
    assert.equal(clip.review.images, clip.review.planned_cells > 0 ? 1 : 0, `${id}: images follow the plan`);
    assert.ok(["clean", "ambiguous", "defect"].includes(clip.review.verdict));
  }

  // Follow-ups exist only for the cases the blinded review left open, and they
  // are compact: a single row of 160 px cells per disputed interval.
  assert.equal(followups.count, 3);
  assert.equal(followups.calls, followups.count);
  assert.equal(followups.images, followups.count);
  assert.equal(followups.cell_px, 160);
  assert.ok(followups.png_bytes > 0 && followups.wire_bytes > followups.png_bytes);
  assert.equal(followups.key_separate, true);
  assert.ok(!followups.key.startsWith(`${followups.dir}/`), "the follow-up key stays outside its inputs");
  assert.ok(followups.png_bytes < receipt.totals.storyboard.png_bytes, "follow-ups stay compact");

  t.diagnostic(summarize(receipt));
});

test("real artwork: blinded samples and the answer key stay separate", async (t) => {
  const result = await measured;
  if (!result.ok) {
    t.skip(result.gap);
    return;
  }
  const { receipt } = result;
  const blinded = path.resolve(receipt.samples.blinded_dir);
  const keyPath = path.resolve(receipt.samples.key);
  assert.equal(receipt.samples.key_separate, true);
  assert.ok(!keyPath.startsWith(`${blinded}${path.sep}`), "the key is outside the review inputs");

  const files = await readdir(blinded);
  const pngs = files.filter((name) => name.endsWith(".png"));
  assert.equal(pngs.length, receipt.samples.count);
  assert.ok(files.includes("manifest.json"));
  assert.ok(!files.some((name) => name.includes("key")), "no key file inside the review inputs");

  const manifest = JSON.parse(await readFile(path.join(blinded, "manifest.json"), "utf8"));
  assert.equal(manifest.cases.length, receipt.samples.count);
  for (const sample of manifest.cases) {
    assert.deepEqual(
      Object.keys(sample).sort(),
      ["file", "id", "pixel_size", "png_bytes", "times_s"],
      `${sample.id}: the blinded manifest carries no category or clip`,
    );
    assert.deepEqual(sample.times_s, receipt.brief.sheet_times_s);
    assert.ok(pngs.includes(sample.file));
  }

  const key = JSON.parse(await readFile(keyPath, "utf8"));
  assert.equal(key.cases.length, receipt.samples.count);
  assert.deepEqual(
    key.cases.map((entry) => entry.id).sort(),
    manifest.cases.map((entry) => entry.id).sort(),
    "the key covers exactly the blinded cases",
  );
  assert.deepEqual(receipt.samples.categories, {
    clean: 2,
    timing: 2,
    contact: 2,
    silhouette: 2,
    accent: 2,
  });
  assert.equal(receipt.samples.analyzer_ok, true);
  for (const entry of key.cases) {
    assert.ok(["clean", "timing", "contact", "silhouette", "accent"].includes(entry.category));
    assert.equal(entry.verdict_ok, true, `${entry.id}: analyzer matches the expected category`);
    if (entry.category === "accent") {
      assert.equal(entry.analyzer.findings, 0, `${entry.id}: the accent keeps a clean defect profile`);
      assert.ok(entry.accent_polish.intentional_findings > 0);
      assert.equal(entry.accent_polish.stylized, true);
    } else {
      const expected = entry.expected.defect;
      for (const kind of expected) {
        assert.ok(entry.analyzer.kinds.includes(kind), `${entry.id}: ${kind} detected`);
      }
    }
  }

  // Follow-up inputs stay blinded and carry only the disputed times.
  const followupDir = path.resolve(receipt.followups.dir);
  const followupKeyPath = path.resolve(receipt.followups.key);
  assert.ok(!followupKeyPath.startsWith(`${followupDir}${path.sep}`));
  const followupFiles = (await readdir(followupDir)).filter((name) => name.endsWith(".png"));
  assert.equal(followupFiles.length, receipt.followups.count);
  const followupManifest = JSON.parse(
    await readFile(path.join(followupDir, "manifest.json"), "utf8"),
  );
  assert.equal(followupManifest.cases.length, receipt.followups.count);
  for (const sample of followupManifest.cases) {
    assert.deepEqual(
      Object.keys(sample).sort(),
      ["file", "id", "pixel_size", "png_bytes", "times_s"],
      `${sample.id}: the follow-up manifest stays category-free`,
    );
    assert.ok(followupFiles.includes(sample.file));
    assert.equal(sample.pixel_size, `${sample.times_s.length * 160}x160`);
  }
  assert.ok(!(await readdir(followupDir)).some((name) => name.includes("key")));
  const followupKey = JSON.parse(await readFile(followupKeyPath, "utf8"));
  const keyClips = new Map(key.cases.map((entry) => [entry.id, entry.clip]));
  assert.equal(followupKey.cases.length, receipt.followups.count);
  for (const entry of followupKey.cases) {
    assert.equal(keyClips.get(entry.id), entry.clip, `${entry.id}: follow-up key agrees with the key`);
    assert.equal(entry.category, key.cases.find((item) => item.id === entry.id).category);
    assert.equal(typeof entry.reason, "string");
  }
});
