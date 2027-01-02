import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  acquireRunLease,
  createDurableProductionRun,
  invalidateDependentStages,
  loadDurableRun,
  reconcileProviderJobs,
  recordProviderJob,
  recoverStuckRuns,
  replayRunEvents,
  requestDurableApproval,
  requestRunCancellation,
  resolveDurableApproval,
  retryDurableStage,
  saveDurableRun,
  transitionDurableRun
} from './production-run.mjs';

test('durable ProductionRun enforces transitions, approvals, cancel survival, and verified delivery receipt', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-prun-'));
  try {
    let run = createDurableProductionRun({ runId: 'prun-test-1', sessionId: 'sess-1', projectId: 'demo', brief: '30s reel' });
    run = transitionDurableRun(run, 'briefing');
    run = transitionDurableRun(run, 'planning');
    assert.throws(() => transitionDurableRun(run, 'completed'), /verified, playable DeliveryReceipt/);

    // Request approval -> pending persists across reload and blocks advancement
    run = requestDurableApproval(run, { id: 'apr-1', action: 'Generate image', risk: 'external-paid', digest: 'd'.repeat(64), estimatedUsd: 0.04 });
    await saveDurableRun(dir, run);
    const reloaded = await loadDurableRun(dir, 'prun-test-1');
    assert.equal(reloaded.status, 'waiting_for_approval');
    assert.throws(() => transitionDurableRun(reloaded, 'planning_validation'), /approval is still pending/);
    assert.throws(() => resolveDurableApproval(reloaded, { id: 'apr-1', decision: 'approved', digest: 'd'.repeat(64), actor: 'child-agent' }), /cannot approve/);
    assert.throws(() => resolveDurableApproval(reloaded, { id: 'apr-1', decision: 'approved', digest: 'x'.repeat(64), actor: 'user' }), /digest mismatch/);

    const approved = resolveDurableApproval(reloaded, { id: 'apr-1', decision: 'approved', digest: 'd'.repeat(64), actor: 'user' });
    let completed = transitionDurableRun(approved, 'delivery_verification', { skipReason: 'unit-test-skip-intermediate' });
    completed = transitionDurableRun(completed, 'completed', {
      deliveryReceipt: { verified: true, playable: true, sha256: 'a'.repeat(64), path: '/out/final.mp4' }
    });
    assert.equal(completed.status, 'completed');
    assert.equal(completed.progress, 100);
    const replayed = replayRunEvents(completed, 2);
    assert.ok(replayed.events.length >= 2);
    assert.ok(replayed.events.every(e => e.seq > 2));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('reconciliation handles stale leases, durable cancels, paid provider job dedupe, partial invalidation, and corrupt checkpoints', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-prun-rec-'));
  try {
    // 1. Stale lease paused on recovery
    let r1 = createDurableProductionRun({ runId: 'prun-stale', projectId: 'demo' });
    r1 = transitionDurableRun(r1, 'briefing');
    r1 = transitionDurableRun(r1, 'planning');
    r1 = acquireRunLease(r1, { ownerId: 'worker-old', ttlMs: 5_000, nowMs: 1_000 });
    await saveDurableRun(dir, r1);

    // 2. Durable cancel survives restart
    let r2 = createDurableProductionRun({ runId: 'prun-cancel', projectId: 'demo' });
    r2 = transitionDurableRun(r2, 'briefing');
    r2 = requestRunCancellation(r2, 'User hit stop');
    await saveDurableRun(dir, r2);

    // 3. Pending approval stays waiting_for_approval
    let r3 = createDurableProductionRun({ runId: 'prun-apr', projectId: 'demo' });
    r3 = requestDurableApproval(r3, { id: 'apr-hold', action: 'Paid video', digest: 'e'.repeat(64) });
    await saveDurableRun(dir, r3);

    // 4. Corrupt checkpoint flagged safely
    await writeFile(path.join(dir, 'prun-corrupt.json'), '{not-valid-json', 'utf8');

    const actions = await recoverStuckRuns(dir, { nowMs: 100_000 });
    assert.ok(actions.some(a => a.runId === 'prun-stale' && a.action === 'stale-lease-paused'));
    assert.ok(actions.some(a => a.runId === 'prun-cancel' && a.action === 'cancelled-on-recovery'));
    assert.ok(actions.some(a => a.runId === 'prun-apr' && a.action === 'approval-preserved'));
    assert.ok(actions.some(a => a.runId === 'prun-corrupt' && a.action === 'corrupt-checkpoint-flagged'));
    assert.equal((await loadDurableRun(dir, 'prun-corrupt')).corruptCheckpoint, true);

    // Paid provider job idempotency & reconciliation before retry
    let r4 = createDurableProductionRun({ runId: 'prun-prov', projectId: 'demo', projectIrSha256: 'hash-v1' });
    const rec1 = recordProviderJob(r4, { provider: 'openrouter-image', operation: 'image.generate', idempotencyKey: 'key-1', externalJobId: 'ext-42', estimatedUsd: 0.05 });
    const rec2 = recordProviderJob(rec1.run, { provider: 'openrouter-image', operation: 'image.generate', idempotencyKey: 'key-1', estimatedUsd: 0.05 });
    assert.equal(rec2.deduplicated, true);
    assert.equal(rec2.run.providerJobs.length, 1);
    const reconciled = await reconcileProviderJobs(rec2.run, async job => ({ externalJobId: job.externalJobId, status: 'completed' }));
    assert.equal(reconciled.reconciled[0].status, 'completed');

    // Partial invalidation keeps earlier completed stages intact
    let r5 = transitionDurableRun(reconciled.run, 'briefing');
    r5 = transitionDurableRun(r5, 'planning');
    r5 = transitionDurableRun(r5, 'planning_validation');
    r5 = transitionDurableRun(r5, 'asset_preparation');
    r5 = transitionDurableRun(r5, 'scene_authoring');
    r5 = transitionDurableRun(r5, 'project_compilation');
    const inv = invalidateDependentStages(r5, { fromStage: 'project_compilation', newProjectIrSha256: 'hash-v2' });
    assert.equal(inv.stages.find(s => s.stage === 'planning').status, 'completed');
    assert.equal(inv.stages.find(s => s.stage === 'project_compilation').status, 'pending');
    const retried = retryDurableStage(inv, 'project_compilation');
    assert.equal(retried.status, 'project_compilation');
    assert.equal(retried.stages.find(s => s.stage === 'planning').status, 'completed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
