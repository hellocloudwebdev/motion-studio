import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRenderJobQueue } from '../src/job-queue.mjs';

test('persist() captures write failures in lastPersistError and calls onPersistError without swallowing', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-rjq-persist-'));
  try {
    // Load first while the path does not exist (ENOENT on all OSes), then place
    // a regular file at the parent path so persist() deterministically fails on
    // Windows, Linux, and macOS (POSIX readFile throws ENOTDIR during load()).
    const blockerFile = path.join(dir, 'not-a-dir');
    const badStore = path.join(blockerFile, 'jobs.json');

    const observed = [];
    const queue = createRenderJobQueue({
      storeFile: badStore,
      onPersistError: (err, record) => observed.push({ errCode: err?.code, record })
    });
    await queue.load();
    await writeFile(blockerFile, 'block', 'utf8');

    await queue.enqueue({ projectId: 'persist-fail', idempotencyKey: 'pf-1', autoStart: false });
    const lastErr = queue.getLastPersistError();
    assert.ok(lastErr, 'lastPersistError must be recorded on disk failure');
    assert.ok(typeof lastErr.code === 'string' && lastErr.code.length > 0);
    assert.ok(typeof lastErr.message === 'string' && lastErr.message.length > 0);
    assert.equal(observed.length, 1);

    const stats = await queue.stats();
    assert.ok(stats.lastPersistError, 'stats() must surface lastPersistError');
    assert.equal(stats.queued, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('retryJob() clears job.artifact, archives prior attempts in attemptHistory, and updates attempt count', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-rjq-retry-'));
  const storeFile = path.join(dir, 'jobs.json');
  try {
    let run = 0;
    const queue = createRenderJobQueue({
      storeFile,
      runner: async ctx => {
        run += 1;
        await ctx.update('rendering', { progress: 40 });
        if (run === 1) {
          await ctx.update('verifying', {
            progress: 90,
            artifact: { path: '/tmp/stale-partial.mp4', sha256: 'b'.repeat(64), verified: false }
          });
          const err = new Error('QA failed on attempt 1');
          err.code = 'RENDER_QA_FAILED';
          throw err;
        }
        return { path: '/tmp/final-good.mp4', sha256: 'c'.repeat(64), verified: true };
      }
    });

    const { job } = await queue.enqueue({ projectId: 'retry-proj', idempotencyKey: 'rt-1' });
    await queue.waitForIdle();
    const failed = await queue.get(job.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.attempts, 1);
    assert.equal(failed.attempt, 1);
    assert.equal(failed.artifact?.path, '/tmp/stale-partial.mp4');

    const requeued = await queue.retryJob(job.id);
    assert.equal(requeued.artifact, null, 'retryJob must clear stale artifact');
    assert.equal(requeued.error, null, 'retryJob must clear prior error');
    assert.equal(requeued.attemptHistory.length, 1);
    assert.equal(requeued.attemptHistory[0].attempt, 1);
    assert.equal(requeued.attemptHistory[0].error?.code, 'RENDER_QA_FAILED');
    assert.equal(requeued.attemptHistory[0].artifact?.path, '/tmp/stale-partial.mp4');

    await queue.waitForIdle();
    const done = await queue.get(job.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.attempts, 2);
    assert.equal(done.attempt, 2);
    assert.equal(done.attemptHistory.length, 1);
    assert.equal(done.artifact?.path, '/tmp/final-good.mp4');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stats(), position(), and opt-in .unref() periodic stale sweep work accurately', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-rjq-sweep-'));
  await mkdir(dir, { recursive: true });
  const storeFile = path.join(dir, 'jobs.json');
  const queue = createRenderJobQueue({ storeFile, runner: null, staleTimeoutMs: 25 });
  try {
    const a = await queue.enqueue({ projectId: 'q-pos', idempotencyKey: 'p-1', autoStart: false });
    const b = await queue.enqueue({ projectId: 'q-pos', idempotencyKey: 'p-2', autoStart: false });
    assert.equal(await queue.position(a.job.id), 1);
    assert.equal(await queue.position(b.job.id), 2);
    assert.equal(await queue.position('rjob-missing'), null);

    await queue.transitionJob(a.job.id, 'preparing', { progress: 10 });
    assert.equal(await queue.position(a.job.id), null);
    assert.equal(await queue.position(b.job.id), 1);

    const s = await queue.stats();
    assert.equal(s.total, 2);
    assert.equal(s.active, 1);
    assert.equal(s.queued, 1);
    assert.equal(s.completed, 0);

    const timer = queue.startStaleSweepInterval({ intervalMs: 30, maxIdleMs: 20 });
    assert.ok(timer);
    await new Promise(resolve => setTimeout(resolve, 140));
    queue.stopStaleSweepInterval();

    const swept = await queue.get(a.job.id);
    assert.equal(swept.status, 'failed');
    assert.equal(swept.error?.code, 'HEARTBEAT_TIMEOUT');
  } finally {
    queue.stopStaleSweepInterval();
    await rm(dir, { recursive: true, force: true });
  }
});
