// Focused standalone MCP checks for bounded motion repair.
//
// The committed `crates/wasm/pkg` module backs these checks, so every step runs
// on the real WebAssembly store through the same `composeScope` layer the stdio
// server uses. The document is the committed flawed motion-quality fixture,
// which carries one measurable defect per broken rule.
//
// Coverage:
//
//   1. a real repair keeps a step that removes the planted foot slide and
//      reports the measured before/after evidence, report byte counts and the
//      unresolved findings the attempt left;
//   2. a regression is rejected and undone in the same call, so a harmful
//      correction never stays committed;
//   3. a step without measurable improvement stops the repair and is undone;
//   4. a declared intentional exception keeps its finding out of the counts, so
//      an accepted stylization is neither a defect nor a reward;
//   5. a clip covered by a bone lock or by `protected_nodes` is refused before
//      any write, and a stale `base_revision` is refused with no partial repair;
//   6. the step budget stops after the accepted step and lists the pending ones,
//      and a failure mid-repair restores the checkpoint saved before the edit;
//   7. malformed repair requests are refused before any write.
//
// Run with: node --test animator/mcp/tests/standalone-motion-repair.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';

import {
  MAX_REPAIR_STEPS,
  REPAIR_RESTORE_MODES,
  composeScope,
  repairClipBlockers,
  repairReportMetrics,
  repairStepVerdict,
  repairUnresolvedIssues,
} from '../scope.mjs';
import { createStandalone } from '../standalone.mjs';

const FLAWED_RON = readFileSync(
  new URL('../../../reference/motion-quality/flawed/animator.ron', import.meta.url),
  'utf8',
);
const CLIP = 'sliding_plant';
const LOOP_CLIP = 'broken_loop';
const SKIN = 'bench';
const SAMPLE_COUNT = 65;
const THRESHOLDS = Object.freeze({ joint_break_units: 0.5, speed_units_per_s: 500 });
const CONTACT_WINDOWS = Object.freeze([
  { node: 'tip', start_s: 0.3, end_s: 0.9, max_slide_units: 1 },
]);
const LOOP_THRESHOLDS = Object.freeze({
  joint_break_units: 0.5,
  loop_gap_units: 0.5,
  loop_velocity_units_per_s: 10,
});
const DRIFT_STEP = Object.freeze({
  type: 'correct_contact_drift',
  clip: CLIP,
  skin: SKIN,
  node: 'tip',
  start_s: 0.3,
  end_s: 0.9,
});
const SLIDE_EXCEPTION = Object.freeze({
  check: 'support',
  kind: 'foot_slide',
  node: 'tip',
  from_s: 0.0,
  to_s: 1.0,
  reason: 'the authored slide is the clip',
  stylization: true,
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
const bytes = (result) => Buffer.byteLength(result.content[0].text, 'utf8');

const repairArgs = (commands, repair) => ({
  base_revision: 0,
  commands,
  motion_repair: {
    sample_count: SAMPLE_COUNT,
    thresholds: THRESHOLDS,
    contact_windows: CONTACT_WINDOWS,
    report: { frame_rate: 24 },
    ...repair,
  },
});

describe('standalone bounded motion repair', () => {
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

  const snapshot = async () =>
    okOf(await tools.call('animator_inspect', { mode: 'snapshot' }));

  test('a real repair keeps the step that removes the foot slide', async () => {
    const before = await snapshot();
    const result = await tools.call('animator_apply', repairArgs([DRIFT_STEP], {}));
    const applied = okOf(result);
    assert.equal(applied.revision, 1);
    const repair = applied.repair;
    assert.equal(repair.stop, 'exhausted');
    assert.equal(repair.skin, SKIN);
    assert.equal(repair.sample_count, SAMPLE_COUNT);
    assert.deepEqual(repair.thresholds.provided, ['joint_break_units', 'speed_units_per_s']);
    assert.equal(repair.accepted, 1);
    assert.equal(repair.rejected, 0);
    assert.deepEqual(repair.pending, []);
    assert.equal(repair.checkpoint, null);
    assert.equal(repair.restored, false);

    const [step] = repair.steps;
    assert.equal(step.type, 'correct_contact_drift');
    assert.equal(step.clip, CLIP);
    assert.equal(step.verdict, 'improved');
    assert.match(step.reason, /error findings fell from 1 to 0/);
    assert.equal(step.before_revision, 0);
    assert.equal(step.after_revision, 1);
    assert.equal(step.before.errors, 1);
    assert.equal(step.after.errors, 0);
    // The accepted step also added measured warnings; the reply names them
    // instead of hiding the trade behind one score.
    assert.ok(step.after.warnings > step.before.warnings);
    assert.equal(step.metrics[0].after_drift_units, 0);

    // The unresolved findings are the ones the step did not resolve, bounded
    // and referenced in the report's own order.
    assert.equal(repair.unresolved.total, step.after.warnings);
    assert.equal(repair.unresolved.returned, repair.unresolved.total);
    assert.equal(repair.unresolved.truncated, false);
    assert.ok(repair.unresolved.issues.every((issue) => issue.clip === CLIP));
    assert.match(repair.unresolved.issues[0].detail, /^report\.findings\[\d+\]$/);

    // The before/after evidence is the same aggregated report the repair read,
    // and the reply reports its measured sizes.
    const [clip] = repair.clips;
    assert.equal(clip.clip, CLIP);
    assert.deepEqual(clip.before, step.before);
    assert.deepEqual(clip.after, step.after);
    assert.ok(clip.report_bytes.before > 0);
    assert.ok(clip.report_bytes.after > 0);
    assert.equal(repair.report_bytes.before, clip.report_bytes.before);
    assert.equal(repair.report_bytes.after, clip.report_bytes.after);

    const after = await snapshot();
    assert.equal(after.revision, 1);
    assert.notDeepEqual(after.document, before.document);
    assert.ok(bytes(result) < 4096, `repair reply is ${bytes(result)} B`);
  });

  test('a regression is rejected and undone in the same call', async () => {
    const before = await snapshot();
    const result = await tools.call(
      'animator_apply',
      repairArgs(
        [
          {
            type: 'correct_contact_drift',
            clip: LOOP_CLIP,
            skin: SKIN,
            node: 'tip',
            start_s: 0.0,
            end_s: 1.0,
          },
        ],
        { thresholds: LOOP_THRESHOLDS, contact_windows: undefined },
      ),
    );
    const applied = okOf(result);
    const repair = applied.repair;
    assert.equal(repair.stop, 'exhausted');
    assert.equal(repair.accepted, 0);
    assert.equal(repair.rejected, 1);
    const [step] = repair.steps;
    assert.equal(step.verdict, 'regressed');
    assert.equal(step.undone, true);
    assert.equal(step.before.errors, 0);
    assert.equal(step.after.errors, 0);
    assert.ok(step.after.warnings > step.before.warnings);
    assert.equal(repair.unresolved.total, step.before.warnings);

    // One apply and its undo, so the harmful correction is not left behind.
    assert.equal(applied.revision, 2);
    const after = await snapshot();
    assert.equal(after.revision, 2);
    assert.deepEqual(after.document, before.document);
  });

  test('a step without measured improvement stops the repair', async () => {
    const before = await snapshot();
    const applied = okOf(
      await tools.call(
        'animator_apply',
        repairArgs(
          [
            { type: 'filter_clip_motion', clip: LOOP_CLIP },
            { type: 'simplify_clip_motion', clip: LOOP_CLIP, tolerance: 0.001 },
          ],
          { thresholds: LOOP_THRESHOLDS, contact_windows: undefined },
        ),
      ),
    );
    const repair = applied.repair;
    assert.equal(repair.stop, 'no_improvement');
    assert.equal(repair.accepted, 0);
    assert.equal(repair.rejected, 1);
    assert.equal(repair.steps[0].verdict, 'no_improvement');
    assert.equal(repair.steps[0].undone, true);
    // The unvisited candidate stays listed rather than being reported as tried.
    assert.deepEqual(repair.pending, [
      { index: 1, type: 'simplify_clip_motion', clip: LOOP_CLIP },
    ]);
    assert.equal(applied.revision, 2);
    assert.deepEqual((await snapshot()).document, before.document);
  });

  test('a declared exception is preserved instead of repaired away', async () => {
    const before = await snapshot();
    const applied = okOf(
      await tools.call(
        'animator_apply',
        repairArgs([DRIFT_STEP], {
          report: { frame_rate: 24, exceptions: [SLIDE_EXCEPTION] },
        }),
      ),
    );
    const repair = applied.repair;
    assert.equal(repair.exception_count, 1);
    assert.equal(repair.intentional_finding_count, 1);
    const [step] = repair.steps;
    // The only unaccepted defect is gone from the counts, so the step trades a
    // stylization for new warnings and is rejected rather than rewarded.
    assert.equal(step.before.errors, 0);
    assert.equal(step.before.intentional, 1);
    assert.equal(step.verdict, 'regressed');
    assert.equal(step.after.intentional, 0);
    assert.equal(repair.accepted, 0);
    assert.equal(repair.rejected, 1);
    assert.equal(repair.unresolved.total, 0);
    assert.deepEqual((await snapshot()).document, before.document);
  });

  test('a locked clip and a protected node are refused before any write', async () => {
    assert.deepEqual(
      okOf(
        await tools.call('animator_apply', {
          base_revision: 0,
          command: { type: 'set_locked_bones', nodes: ['tip'] },
        }),
      ),
      { ok: true, revision: 1 },
    );
    const before = await snapshot();
    const locked = refuseOf(
      await tools.call('animator_apply', { ...repairArgs([DRIFT_STEP], {}), base_revision: 1 }),
    );
    assert.equal(locked.error.code, 'locked');
    assert.equal(locked.error.clip, CLIP);
    assert.deepEqual(locked.error.protected, [{ kind: 'bone', node: 'tip' }]);
    assert.equal(locked.revision, 1);
    assert.deepEqual((await snapshot()).document, before.document);

    // The same refusal covers a caller-declared read-only node.
    assert.equal(okOf(await tools.call('animator_open', { content: FLAWED_RON })).revision, 0);
    const protectedNode = refuseOf(
      await tools.call(
        'animator_apply',
        repairArgs([DRIFT_STEP], { protected_nodes: ['tip'] }),
      ),
    );
    assert.equal(protectedNode.error.code, 'locked');
    assert.deepEqual(protectedNode.error.protected, [{ kind: 'protected_node', node: 'tip' }]);
    assert.equal(protectedNode.revision, 0);

    // A stale revision is refused before the first step, not after a partial run.
    assert.deepEqual(
      okOf(
        await tools.call('animator_apply', {
          base_revision: 0,
          command: {
            type: 'set_keyframe',
            clip: CLIP,
            node: 'tip',
            channel: 'translation',
            time_s: 0.5,
            value: { x: 0, y: 0 },
          },
        }),
      ),
      { ok: true, revision: 1 },
    );
    const staleBefore = await snapshot();
    const stale = refuseOf(
      await tools.call('animator_apply', repairArgs([DRIFT_STEP], {})),
    );
    assert.equal(stale.error.code, 'stale_revision');
    assert.equal(stale.error.expected, 0);
    assert.equal(stale.error.actual, 1);
    assert.equal(stale.revision, 1);
    assert.deepEqual((await snapshot()).document, staleBefore.document);
  });

  test('the step budget stops and lists what it did not try', async () => {
    const applied = okOf(
      await tools.call(
        'animator_apply',
        repairArgs(
          [DRIFT_STEP, { type: 'simplify_clip_motion', clip: CLIP, tolerance: 1e-6 }],
          { max_steps: 1 },
        ),
      ),
    );
    const repair = applied.repair;
    assert.equal(repair.stop, 'budget');
    assert.equal(repair.detail, 'max_steps');
    assert.equal(repair.accepted, 1);
    assert.deepEqual(repair.budget, { max_steps: 1, max_rejections: 1 });
    assert.deepEqual(repair.pending, [
      { index: 1, type: 'simplify_clip_motion', clip: CLIP },
    ]);
    assert.equal(repair.steps.length, 1);
    assert.equal(repair.steps[0].verdict, 'improved');
    assert.equal(applied.revision, 1);
  });

  test('a mid-repair failure restores the checkpoint saved before the edit', async () => {
    const before = await snapshot();
    const applied = okOf(
      await tools.call(
        'animator_apply',
        repairArgs(
          [DRIFT_STEP, { type: 'simplify_clip_motion', clip: CLIP, samples_per_span: 0 }],
          { checkpoint: 'before-repair' },
        ),
      ),
    );
    const repair = applied.repair;
    assert.equal(repair.stop, 'error');
    assert.equal(repair.detail, 'invalid_argument');
    assert.equal(repair.checkpoint, 'before-repair');
    assert.equal(repair.restore, 'on_error');
    assert.equal(repair.restored, true);
    assert.equal(repair.restore_error, null);
    assert.equal(repair.accepted, 1);
    assert.equal(repair.pending.length, 1);
    assert.equal(repair.pending[0].type, 'simplify_clip_motion');
    // The accepted step and the restore each advance the revision, and the
    // document is back at the pre-repair state.
    assert.equal(applied.revision, 2);
    const after = await snapshot();
    assert.deepEqual(after.document, before.document);
    const checkpoints = okOf(
      await tools.call('animator_checkpoint', { operation: 'list' }),
    );
    assert.deepEqual(
      checkpoints.checkpoints.map((entry) => entry.name),
      ['before-repair'],
    );
  });

  test('malformed repair requests are refused before any write', async () => {
    const before = await snapshot();
    const cases = [
      [repairArgs([DRIFT_STEP], {}), { preview: true }, 'invalid_argument'],
      [repairArgs([DRIFT_STEP], {}), { motion_delta: { sample_count: 65 } }, 'invalid_argument'],
      [
        {
          base_revision: 0,
          commands: [{ type: 'set_keyframe', clip: CLIP }],
          motion_repair: { sample_count: SAMPLE_COUNT, thresholds: THRESHOLDS },
        },
        {},
        'invalid_argument',
      ],
      [
        {
          base_revision: 0,
          commands: [DRIFT_STEP],
          motion_repair: { sample_count: SAMPLE_COUNT },
        },
        {},
        'invalid_argument',
      ],
      [
        {
          base_revision: 0,
          commands: [DRIFT_STEP],
          motion_repair: { sample_count: 2, thresholds: THRESHOLDS },
        },
        {},
        'invalid_argument',
      ],
      [
        {
          base_revision: 0,
          commands: [DRIFT_STEP],
          motion_repair: { sample_count: SAMPLE_COUNT, thresholds: THRESHOLDS, invented: 1 },
        },
        {},
        'invalid_argument',
      ],
      [
        {
          base_revision: 0,
          commands: [DRIFT_STEP],
          motion_repair: { sample_count: SAMPLE_COUNT, thresholds: THRESHOLDS, restore: 'later' },
        },
        {},
        'invalid_argument',
      ],
      [
        {
          base_revision: 0,
          commands: Array.from({ length: MAX_REPAIR_STEPS + 1 }, () => DRIFT_STEP),
          motion_repair: { sample_count: SAMPLE_COUNT, thresholds: THRESHOLDS },
        },
        {},
        'invalid_argument',
      ],
      [
        {
          base_revision: 0,
          commands: [{ ...DRIFT_STEP, clip: 'missing_clip' }],
          motion_repair: { sample_count: SAMPLE_COUNT, thresholds: THRESHOLDS },
        },
        {},
        'unknown_clip',
      ],
    ];
    for (const [args, extra, code] of cases) {
      const refused = refuseOf(await tools.call('animator_apply', { ...args, ...extra }));
      assert.equal(refused.error.code, code, JSON.stringify(refused));
    }
    const after = await snapshot();
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.document, before.document);
  });

  test('the verdict and evidence helpers are pure measurements', () => {
    const counts = (errors, warnings, measured = 2, intentional = 0) => ({
      errors,
      warnings,
      intentional,
      measured_checks: measured,
      truncated: false,
    });
    assert.equal(repairStepVerdict(counts(1, 0), counts(0, 3)).verdict, 'improved');
    assert.equal(repairStepVerdict(counts(0, 0), counts(1, 0)).verdict, 'regressed');
    assert.equal(repairStepVerdict(counts(0, 1), counts(0, 2)).verdict, 'regressed');
    assert.equal(repairStepVerdict(counts(0, 1), counts(0, 1, 1)).verdict, 'regressed');
    assert.equal(repairStepVerdict(counts(0, 1), counts(0, 1)).verdict, 'no_improvement');
    assert.deepEqual(REPAIR_RESTORE_MODES, ['on_error', 'always', 'never']);

    const report = {
      truncated: false,
      source_truncated: false,
      checks: [
        { check: 'support', availability: { state: 'measured' }, finding_count: 1 },
        { check: 'loop', availability: { state: 'not_applicable' }, finding_count: 0 },
      ],
      findings: [
        { check: 'support', kind: 'foot_slide', severity: 'error', value: 19 },
        {
          check: 'support',
          kind: 'foot_slide',
          severity: 'error',
          value: 18,
          intentional: { reason: 'authored', stylization: true },
        },
      ],
    };
    assert.deepEqual(repairReportMetrics(report), {
      errors: 1,
      warnings: 0,
      intentional: 1,
      measured_checks: 1,
      truncated: false,
    });
    const unresolved = repairUnresolvedIssues(report, 1);
    assert.equal(unresolved.total, 1);
    assert.equal(unresolved.returned, 1);
    assert.equal(unresolved.issues[0].detail, 'report.findings[0]');

    const document = {
      locked_bones: ['tip'],
      locked_tracks: [{ clip: CLIP, node: 'arm' }],
      locked_keys: [{ clip: CLIP, node: 'tip', channel: 'translation', time_s: 0.5 }],
      locked_time_ranges: [{ clip: CLIP, start_s: 0.4, end_s: 0.6 }],
      clips: [
        {
          id: CLIP,
          transform_tracks: [
            {
              node: 'tip',
              translation: [{ time_s: 0.5, value: { x: 0, y: 0 } }],
            },
          ],
        },
      ],
    };
    assert.deepEqual(repairClipBlockers(document, CLIP, ['tip']), [
      { kind: 'bone', node: 'tip' },
      { kind: 'track', clip: CLIP, node: 'arm' },
      { kind: 'key', clip: CLIP, node: 'tip', channel: 'translation', time_s: 0.5 },
      { kind: 'time_range', clip: CLIP, start_s: 0.4, end_s: 0.6 },
      { kind: 'protected_node', node: 'tip' },
    ]);
  });
});
