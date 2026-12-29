import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRenderJobQueue } from './job-queue.mjs';
import { computeCacheKey, createRenderAssetCache } from './asset-cache.mjs';

test('render job queue executes full lifecycle, enforces concurrency=1, and deduplicates idempotency keys', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-rjq-'));
  const storeFile = path.join(dir, 'jobs.json');
  let active = 0, maxObserved = 0;
  try {
    const queue = createRenderJobQueue({
      storeFile,
      maxConcurrency: 1,
      runner: async ctx => {
        active += 1;
        maxObserved = Math.max(maxObserved, active);
        await ctx.update('rendering', { progress: 45, currentStage: 'rendering', log: 'Frames rendering' });
        await new Promise(r => setTimeout(r, 25));
        await ctx.update('encoding', { progress: 80, currentStage: 'encoding' });
        await ctx.update('verifying', { progress: 95, currentStage: 'verifying' });
        active -= 1;
        return { path: '/renders/out.mp4', bytes: 1234 };
      }
    });
    const first = await queue.enqueue({ projectId: 'demo-1', idempotencyKey: 'key-a', quality: 'draft' });
    const dup = await queue.enqueue({ projectId: 'demo-1', idempotencyKey: 'key-a', quality: 'draft' });
    const second = await queue.enqueue({ projectId: 'demo-1', idempotencyKey: 'key-b', quality: 'standard' });
    assert.equal(first.deduplicated, false);
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.job.id, first.job.id);
    assert.equal(second.deduplicated, false);
    await queue.waitForIdle();
    assert.equal(maxObserved, 1);

    const list = await queue.list({ projectId: 'demo-1' });
    assert.equal(list.length, 2);
    assert.ok(list.every(j => j.status === 'completed' && j.progress === 100));
    const persisted = JSON.parse(await readFile(storeFile, 'utf8'));
    assert.equal(persisted.jobs.length, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('render job queue supports crash recovery, stale heartbeat sweeps, cancellation, and retry', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-rjq-rec-'));
  const storeFile = path.join(dir, 'jobs.json');
  try {
    // Seed a job stuck mid-render to simulate an abrupt process crash
    await writeFile(storeFile, JSON.stringify({
      schemaVersion: '1.0.0',
      jobs: [{
        id: 'rjob-crashed', projectId: 'demo-1', idempotencyKey: 'crash-key',
        status: 'rendering', progress: 50, currentStage: 'rendering',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        lastHeartbeatAt: '2026-01-01T00:00:00.000Z', attempts: 1, logs: []
      }]
    }), 'utf8');

    const queue = createRenderJobQueue({ storeFile, runner: null });
    const recovered = await queue.get('rjob-crashed');
    assert.equal(recovered.status, 'failed');
    assert.equal(recovered.error.code, 'CRASH_RECOVERY');
    assert.equal(recovered.error.retryable, true);

    const retried = await queue.retryJob('rjob-crashed');
    assert.equal(retried.status, 'queued');
    await assert.rejects(() => queue.transitionJob('rjob-crashed', 'completed'), /Illegal render job transition/);

    await queue.transitionJob('rjob-crashed', 'preparing', { progress: 15 });
    const stale = await queue.sweepStaleJobs({ maxIdleMs: 10, nowMs: Date.now() + 500 });
    assert.equal(stale.length, 1);
    assert.equal(stale[0].error.code, 'HEARTBEAT_TIMEOUT');

    const cancelled = await queue.cancelJob('rjob-crashed', 'User aborted');
    assert.equal(cancelled.status, 'cancelled');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('render asset cache stores, hits, rejects invalid keys, and prunes by byte budget', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-rcache-'));
  try {
    const cache = createRenderAssetCache({ cacheDir: path.join(dir, 'cache'), maxBytes: 4096 });
    const srcA = path.join(dir, 'a.bin');
    const srcB = path.join(dir, 'b.bin');
    await writeFile(srcA, Buffer.alloc(1024, 1));
    await writeFile(srcB, Buffer.alloc(1024, 2));
    const keyA = computeCacheKey({ scene: 'a' });
    const keyB = computeCacheKey({ scene: 'b' });

    assert.equal(await cache.lookup(keyA), null);
    await cache.storeFile(keyA, srcA, { meta: { scene: 'a' } });
    await new Promise(r => setTimeout(r, 15));
    await cache.storeFile(keyB, srcB, { meta: { scene: 'b' } });

    const hit = await cache.lookup(keyA);
    assert.equal(hit.bytes, 1024);
    assert.deepEqual(hit.meta, { scene: 'a' });
    assert.equal((await cache.stats()).totalBytes, 2048);

    const pruned = await cache.prune({ targetBytes: 1200 });
    assert.equal(pruned.removed, 1);
    assert.equal((await cache.stats()).count, 1);
    await assert.rejects(() => cache.lookup('../../etc/passwd'), /64-char SHA-256/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
