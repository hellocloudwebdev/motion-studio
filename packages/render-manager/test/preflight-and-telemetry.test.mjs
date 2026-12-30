import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkDiskHeadroom, resolveAttemptFrameStore } from '../src/preflight.mjs';
import { createTelemetryLogger, readTelemetryEvents } from '../src/telemetry-log.mjs';

test('checkDiskHeadroom succeeds on real fs via statfs and fails cleanly with INSUFFICIENT_DISK_SPACE', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-preflight-'));
  try {
    const ok = await checkDiskHeadroom(path.join(dir, 'nonexistent', 'nested'), { minFreeBytes: 1024 });
    assert.equal(ok.ok, true);
    assert.ok(ok.freeBytes >= 1024);

    await assert.rejects(
      () => checkDiskHeadroom(dir, {
        minFreeBytes: 100 * 1024 * 1024,
        statfsImpl: async () => ({ bavail: 100, bsize: 4096 })
      }),
      err => err?.code === 'INSUFFICIENT_DISK_SPACE' && err?.freeBytes === 409600 && err?.retryable === false
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolveAttemptFrameStore builds canonical job/attempt frame paths and blocks traversal', () => {
  const root = path.resolve('tmp-output');
  const store = resolveAttemptFrameStore(root, { jobId: 'rjob-42', attempt: 3 });
  assert.equal(store.evidenceDir, path.join(root, 'jobs', 'rjob-42', 'attempt-3'));
  assert.equal(store.framesDir, path.join(root, 'jobs', 'rjob-42', 'attempt-3', 'frames'));
  assert.equal(store.framePattern, path.join(root, 'jobs', 'rjob-42', 'attempt-3', 'frames', 'frame_%06d.png'));
  assert.equal(store.framePathFor(12), path.join(root, 'jobs', 'rjob-42', 'attempt-3', 'frames', 'frame_000012.png'));
  assert.equal(store.telemetryPath, path.join(root, 'jobs', 'rjob-42', 'attempt-3', 'telemetry.jsonl'));

  assert.throws(
    () => resolveAttemptFrameStore(root, { jobId: '../../bad', attempt: 1 }),
    err => err?.code === 'INVALID_JOB_ID'
  );
});

test('createTelemetryLogger appends structured JSONL events incrementally', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-telemetry-'));
  const file = path.join(dir, 'nested', 'telemetry.jsonl');
  try {
    const logger = createTelemetryLogger(file, { baseFields: { jobId: 'rjob-9', attempt: 1 } });
    logger.log('stage_start', { stage: 'prepare' });
    logger.log('frame_rendered', { frame: 0, durationMs: 42 });
    logger.log('stage_done', { stage: 'render', totalFrames: 1 });
    await logger.flush();

    assert.equal(logger.getCount(), 3);
    const events = await readTelemetryEvents(file);
    assert.equal(events.length, 3);
    assert.equal(events[0].event, 'stage_start');
    assert.equal(events[0].jobId, 'rjob-9');
    assert.equal(events[1].frame, 0);
    assert.equal(events[2].totalFrames, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
