import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveAttemptEvidenceDir, buildRenderQaError } from '../src/index.mjs';

test('resolveAttemptEvidenceDir isolates artifacts per jobId and attempt and preserves legacy fallback', () => {
  const outputRoot = path.resolve('tmp-renders');
  assert.equal(resolveAttemptEvidenceDir(outputRoot, {}), null);
  assert.equal(resolveAttemptEvidenceDir(outputRoot, { jobId: null, attempt: 2 }), null);

  const attempt1 = resolveAttemptEvidenceDir(outputRoot, { jobId: 'rjob-abc_1', attempt: 1 });
  const attempt2 = resolveAttemptEvidenceDir(outputRoot, { jobId: 'rjob-abc_1', attempt: 2 });
  assert.equal(attempt1, path.join(outputRoot, 'jobs', 'rjob-abc_1', 'attempt-1'));
  assert.equal(attempt2, path.join(outputRoot, 'jobs', 'rjob-abc_1', 'attempt-2'));
  assert.notEqual(attempt1, attempt2);

  assert.throws(
    () => resolveAttemptEvidenceDir(outputRoot, { jobId: '../escape', attempt: 1 }),
    err => err?.code === 'INVALID_JOB_ID'
  );
});

test('buildRenderQaError returns structured RENDER_QA_FAILED metadata with evidence paths and failed checks', () => {
  const err = buildRenderQaError({
    qaReportPath: '/tmp/jobs/rjob-1/attempt-2/qa-report.json',
    repairPlanPath: '/tmp/jobs/rjob-1/attempt-2/repair-plan.json',
    checks: { hasVideo: true, frameRateMatch: false, mediaAnalysisPassed: false },
    qaResult: {
      defects: [
        { code: 'BLACK_FRAME_INTERIOR', severity: 'critical' },
        { code: 'MINOR_NOTE', severity: 'low' }
      ]
    },
    jobId: 'rjob-1',
    attempt: 2
  });

  assert.ok(err instanceof Error);
  assert.equal(err.code, 'RENDER_QA_FAILED');
  assert.equal(err.qaReportPath, '/tmp/jobs/rjob-1/attempt-2/qa-report.json');
  assert.equal(err.repairPlanPath, '/tmp/jobs/rjob-1/attempt-2/repair-plan.json');
  assert.deepEqual(err.failedChecks, ['frameRateMatch', 'mediaAnalysisPassed']);
  assert.deepEqual(err.failedDefects, ['BLACK_FRAME_INTERIOR']);
  assert.equal(err.attempt, 2);
  assert.equal(err.jobId, 'rjob-1');
  assert.equal(err.retryable, false);
});
