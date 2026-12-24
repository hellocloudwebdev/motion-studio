import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assessHostResources, createCheckpoint, loadLatestCheckpoint, runCancellableTask } from './scheduler.mjs';

test('assessHostResources clamps concurrency on low-RAM or low-CPU hosts', () => {
  const lowRam = assessHostResources({ freeBytes: 800 * 1024 * 1024, totalBytes: 8 * 1024 * 1024 * 1024, cpuCount: 8, requestedWorkers: 4 });
  assert.equal(lowRam.effectiveWorkers, 1);
  assert.equal(lowRam.constrained, true);
  assert.ok(lowRam.reasons.includes('FREE_MEMORY_LOW'));

  const roomy = assessHostResources({ freeBytes: 8 * 1024 * 1024 * 1024, totalBytes: 16 * 1024 * 1024 * 1024, cpuCount: 8, requestedWorkers: 3 });
  assert.equal(roomy.effectiveWorkers, 3);
  assert.equal(roomy.constrained, false);
});

test('checkpoints use monotonic sequence numbers, stay bounded and reject traversal IDs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-cp-'));
  try {
    await assert.rejects(() => createCheckpoint(root, '../escape', {}), /runId must be/);
    for (let i = 1; i <= 5; i += 1) {
      await createCheckpoint(root, 'run-1', { step: i }, { stage: 'render', keep: 3 });
    }
    const files = (await readdir(path.join(root, 'checkpoints', 'run-1'))).sort();
    assert.equal(files.length, 3);
    assert.match(files[2], /^cp-0005-/);
    const latest = await loadLatestCheckpoint(root, 'run-1');
    assert.equal(latest.record.state.step, 5);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('runCancellableTask records a cancelled checkpoint when AbortSignal fires', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-cancel-'));
  try {
    const controller = new AbortController();
    controller.abort();
    const res = await runCancellableTask({
      signal: controller.signal, projectRoot: root, runId: 'run-abort',
      stage: 'render', checkpointState: { completedScenes: ['s1'] },
      task: async () => { throw new Error('should not execute'); }
    });
    assert.equal(res.status, 'cancelled');
    assert.ok(res.checkpoint);
    const latest = await loadLatestCheckpoint(root, 'run-abort');
    assert.equal(latest.record.state.status, 'cancelled');
    assert.deepEqual(latest.record.state.completedScenes, ['s1']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
