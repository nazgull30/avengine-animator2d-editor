// Standalone MCP checks for bounded motion findings and correction deltas.
//
// The committed `crates/wasm/pkg` module backs these checks, so both behaviours
// sit on the real WebAssembly store through the same `composeScope` layer the
// stdio server uses. The document is the committed flawed motion-quality
// fixture, which carries one measurable defect per broken rule.
//
// Coverage:
//
//   1. `animator_analyze { mode: "issues" }` returns a prefix of the existing
//      full report in the runtime's own order, with a stable `detail` index,
//      explicit threshold coverage and an explicit truncation flag;
//   2. a request without thresholds reports finding counts as unavailable
//      instead of presenting an empty list as a clean verdict;
//   3. `animator_apply` with `motion_delta` compares existing diagnostics
//      summaries before and after one correction, keeps the existing measured
//      `metrics`, and reports each row verbatim with an arithmetic delta;
//   4. absent measurements and finding counts without thresholds stay marked
//      unavailable with their reason rather than being filled with a zero;
//   5. a non-correction apply, a preview, a wrong `sample_count` and a wrong
//      page limit are refused before any write.
//
// Run with: node --test animator/mcp/tests/standalone-motion-findings.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';

import {
  ANALYZE_ISSUES_MODE,
  MAX_ISSUES_LIMIT,
  MOTION_DELTA_METRICS,
  composeScope,
  motionIssuePage,
} from '../scope.mjs';
import { createStandalone } from '../standalone.mjs';

const FLAWED_RON = readFileSync(
  new URL('../../../reference/motion-quality/flawed/animator.ron', import.meta.url),
  'utf8',
);
const CLIP = 'broken_loop';
const CONTACT_CLIP = 'sliding_plant';
const SKIN = 'bench';
const THRESHOLDS = Object.freeze({
  joint_break_units: 0.5,
  loop_gap_units: 0.5,
  loop_velocity_units_per_s: 10,
});
const CONTACT_WINDOWS = Object.freeze([
  { node: 'tip', start_s: 0.3, end_s: 0.9, max_slide_units: 1 },
]);
const CONTACT_THRESHOLDS = Object.freeze({
  joint_break_units: 0.5,
  speed_units_per_s: 500,
});

const bodyOf = (result) => JSON.parse(result.content[0].text);
const okOf = (result) => {
  const body = bodyOf(result);
  assert.equal(body.ok, true, result.content[0].text);
  return body;
};
const refuseOf = (result) => {
  const body = bodyOf(result);
  assert.equal(body.ok, false, result.content[0].text);
  assert.equal(result.isError, true);
  return body;
};

const issuesPage = async (tools, args) =>
  okOf(await tools.call('animator_analyze', { mode: ANALYZE_ISSUES_MODE, ...args }));

describe('standalone motion findings and correction deltas', () => {
  let store;
  let tools;

  before(async () => {
    store = await createStandalone();
    tools = composeScope(store, { mode: 'standalone', env: {} });
  });

  after(async () => {
    await store.close();
  });

  beforeEach(async () => {
    assert.equal(okOf(await tools.call('animator_open', { content: FLAWED_RON })).revision, 0);
  });

  test('pages the existing report in its own order with stable detail indices', async () => {
    const full = okOf(
      await tools.call('animator_analyze', {
        clip: CLIP,
        skin: SKIN,
        sample_count: 65,
        mode: 'full',
        thresholds: THRESHOLDS,
      }),
    );
    const page = await issuesPage(tools, {
      clip: CLIP,
      skin: SKIN,
      sample_count: 65,
      limit: 2,
      thresholds: THRESHOLDS,
    });
    assert.equal(page.revision, 0);
    assert.equal(page.clip, CLIP);
    assert.equal(page.skin, SKIN);
    assert.equal(page.sample_count, 65);
    assert.equal(page.detail_base, 'report.issues');
    assert.equal(page.issue_count, full.report.issues.length);
    assert.ok(page.issue_count > 0);
    assert.equal(page.returned, 2);
    assert.equal(page.limit, 2);
    assert.equal(page.issues_truncated, full.report.truncated);
    assert.equal(page.truncated, true);
    assert.equal(page.issue_error_count + page.issue_warning_count, page.issue_count);
    // The page is a prefix of the report, never a re-ranking.
    for (const [index, entry] of page.issues.entries()) {
      const source = full.report.issues[index];
      assert.equal(entry.detail, `report.issues[${index}]`);
      assert.equal(entry.kind, source.kind);
      assert.equal(entry.severity, source.severity);
      assert.equal(entry.node, source.node);
      assert.equal(entry.time_s, source.time_s);
      assert.equal(entry.value, source.value);
      assert.equal(entry.threshold, source.threshold);
      assert.equal(typeof entry.unit, 'string');
    }
    // Every remaining finding stays reachable through its stable detail index.
    const rest = await issuesPage(tools, {
      clip: CLIP,
      skin: SKIN,
      sample_count: 65,
      limit: MAX_ISSUES_LIMIT,
      thresholds: THRESHOLDS,
    });
    assert.equal(rest.returned, rest.issue_count);
    assert.equal(rest.truncated, rest.issues_truncated);
    assert.deepEqual(rest.thresholds.provided, [
      'joint_break_units',
      'loop_gap_units',
      'loop_velocity_units_per_s',
    ]);
    assert.ok(rest.thresholds.missing.includes('ground_nodes'));
    assert.equal(rest.issue_metrics.available, true);
    assert.equal(rest.issue_metrics.reason, null);
  });

  test('treats an omitted target as the documented motion default', async () => {
    const args = { clip: CLIP, skin: SKIN, sample_count: 65, thresholds: THRESHOLDS };
    const implicit = await issuesPage(tools, args);
    const explicit = await issuesPage(tools, { ...args, target: 'motion' });
    assert.deepEqual(implicit, explicit);
    assert.equal(implicit.detail_base, 'report.issues');
    assert.ok(implicit.issue_count > 0);

    // A target outside the documented set stays refused instead of falling
    // back to the default, and the refusal writes nothing.
    const before = okOf(await tools.call('animator_inspect', { mode: 'snapshot' }));
    const invalid = refuseOf(
      await tools.call('animator_analyze', {
        mode: ANALYZE_ISSUES_MODE,
        ...args,
        target: 'skeleton',
      }),
    );
    assert.equal(invalid.error.code, 'invalid_argument');
    assert.equal(invalid.error.path, 'target');
    const after = okOf(await tools.call('animator_inspect', { mode: 'snapshot' }));
    assert.equal(after.revision, before.revision);
  });

  test('reports finding counts as unavailable without thresholds', async () => {
    const page = await issuesPage(tools, {
      clip: CLIP,
      skin: SKIN,
      sample_count: 65,
    });
    assert.equal(page.issue_count, 0);
    assert.deepEqual(page.thresholds.provided, []);
    assert.equal(page.thresholds.missing.length, 8);
    assert.equal(page.issue_metrics.available, false);
    assert.match(page.issue_metrics.reason, /no thresholds/);
    assert.equal(page.issues.length, 0);
    assert.equal(page.truncated, false);
  });

  test('compares existing diagnostics before and after one correction', async () => {
    const applied = okOf(
      await tools.call('animator_apply', {
        base_revision: 0,
        command: {
          type: 'correct_contact_drift',
          clip: CONTACT_CLIP,
          skin: SKIN,
          node: 'tip',
          start_s: 0.3,
          end_s: 0.9,
        },
        motion_delta: {
          sample_count: 65,
          thresholds: CONTACT_THRESHOLDS,
          contact_windows: CONTACT_WINDOWS,
        },
      }),
    );
    assert.equal(applied.revision, 1);
    // The existing correction metric is preserved next to the comparison.
    assert.equal(applied.metrics[0].type, 'correct_contact_drift');
    assert.equal(applied.metrics[0].after_drift_units, 0);
    assert.equal(applied.motion_delta.length, 1);
    const [delta] = applied.motion_delta;
    assert.equal(delta.clip, CONTACT_CLIP);
    assert.equal(delta.skin, SKIN);
    assert.equal(delta.sample_count, 65);
    assert.equal(delta.before_revision, 0);
    assert.equal(delta.after_revision, 1);
    assert.equal(delta.issue_metrics_available, true);
    assert.equal(delta.issues_truncated, false);
    assert.deepEqual(delta.thresholds.provided, [
      'joint_break_units',
      'speed_units_per_s',
    ]);
    assert.equal(delta.metrics.length, MOTION_DELTA_METRICS.length);
    // Each row names an existing summary value and reports raw measurements.
    assert.deepEqual(
      delta.metrics.map((entry) => entry.detail),
      MOTION_DELTA_METRICS.map((entry) => entry.detail),
    );
    for (const entry of delta.metrics) {
      assert.equal(typeof entry.unit, 'string');
      if (entry.available) {
        assert.equal(entry.delta, entry.after - entry.before);
      } else {
        assert.equal(entry.delta, null);
        assert.equal(typeof entry.reason, 'string');
      }
    }
    const row = (detail) => delta.metrics.find((entry) => entry.detail === detail);
    const slide = row('summary.max_contact_slide.max_slide_units');
    assert.equal(slide.available, true);
    assert.ok(slide.before > 1);
    assert.equal(slide.after, 0);
    assert.ok(slide.delta < 0);
    // The repair removes the explicit error and the comparison says so.
    const errors = row('summary.issue_error_count');
    assert.equal(errors.available, true);
    assert.equal(errors.delta, -1);
    // A metric this request never measures stays unavailable, not zero.
    const gap = row('summary.max_loop_gap.world_translation_units');
    assert.equal(gap.available, false);
    assert.equal(gap.before, null);
    assert.equal(gap.after, null);
  });

  test('marks finding-count deltas unavailable without thresholds', async () => {
    const applied = okOf(
      await tools.call('animator_apply', {
        base_revision: 0,
        command: {
          type: 'correct_contact_drift',
          clip: CONTACT_CLIP,
          skin: SKIN,
          node: 'tip',
          start_s: 0.3,
          end_s: 0.9,
        },
        motion_delta: { sample_count: 65, contact_windows: CONTACT_WINDOWS },
      }),
    );
    const [delta] = applied.motion_delta;
    assert.equal(delta.issue_metrics_available, false);
    assert.deepEqual(delta.thresholds.provided, []);
    const counts = delta.metrics.filter((entry) => entry.detail.startsWith('summary.issue_'));
    assert.ok(counts.length > 0);
    for (const entry of counts) {
      if (entry.before !== null && entry.after !== null) {
        assert.equal(entry.available, false);
        assert.match(entry.reason, /no thresholds/);
      }
    }
    const slide = delta.metrics.find(
      (entry) => entry.detail === 'summary.max_contact_slide.max_slide_units',
    );
    assert.equal(slide.available, true);
    assert.ok(slide.delta < 0);
  });

  test('refuses a delta request it cannot honour before writing', async () => {
    const before = okOf(await tools.call('animator_inspect', { mode: 'snapshot' }));
    const limitCase = refuseOf(
      await tools.call('animator_analyze', {
        mode: ANALYZE_ISSUES_MODE,
        clip: CLIP,
        skin: SKIN,
        sample_count: 65,
        limit: MAX_ISSUES_LIMIT + 1,
      }),
    );
    assert.equal(limitCase.error.code, 'invalid_argument');
    const meshCase = refuseOf(
      await tools.call('animator_analyze', {
        mode: ANALYZE_ISSUES_MODE,
        clip: CLIP,
        skin: SKIN,
        sample_count: 65,
        target: 'mesh',
      }),
    );
    assert.equal(meshCase.error.code, 'invalid_argument');

    const notCorrection = refuseOf(
      await tools.call('animator_apply', {
        base_revision: 0,
        command: { type: 'set_keyframe', clip: CLIP },
        motion_delta: { sample_count: 65 },
      }),
    );
    assert.equal(notCorrection.error.code, 'invalid_argument');

    const preview = refuseOf(
      await tools.call('animator_apply', {
        base_revision: 0,
        preview: true,
        command: {
          type: 'repair_clip_loop_seam',
          clip: CLIP,
        },
        motion_delta: { sample_count: 65 },
      }),
    );
    assert.equal(preview.error.code, 'invalid_argument');

    const samples = refuseOf(
      await tools.call('animator_apply', {
        base_revision: 0,
        command: { type: 'repair_clip_loop_seam', clip: CLIP },
        motion_delta: { sample_count: 2 },
      }),
    );
    assert.equal(samples.error.code, 'invalid_argument');

    const after = okOf(await tools.call('animator_inspect', { mode: 'snapshot' }));
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.document, before.document);
  });

  test('the pure page keeps a bounded prefix of one report', () => {
    const report = {
      truncated: false,
      issues: [
        {
          kind: 'loop_gap',
          severity: 'warning',
          node: 'tip',
          time_s: 0,
          value: 3,
          threshold: 1,
        },
        {
          kind: 'foot_slide',
          severity: 'error',
          node: 'tip',
          time_s: 0.5,
          value: 2,
          threshold: 1,
        },
      ],
    };
    const page = motionIssuePage(report, { limit: 1, thresholds: { loop_gap_units: 1 } });
    assert.equal(page.issue_count, 2);
    assert.equal(page.returned, 1);
    assert.equal(page.issues[0].detail, 'report.issues[0]');
    assert.equal(page.issues[0].unit, 'rig_units');
    assert.equal(page.truncated, true);
    assert.equal(page.issue_error_count, 1);
    assert.equal(page.issue_warning_count, 1);
    assert.equal(page.issue_metrics.available, true);
  });
});
