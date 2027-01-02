import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadAgentRun, runAgentDag, selectSpecialistRoles, validateAgentTaskOutput } from './agent-supervisor.mjs';

test('selectSpecialistRoles chooses minimal relevant specialists dynamically', () => {
  const simple = selectSpecialistRoles('Create a 15s 2D title card');
  assert.ok(simple.includes('motion-director') && simple.includes('motion-designer') && simple.includes('quality-reviewer'));
  assert.ok(!simple.includes('3d-specialist'));
  assert.ok(!simple.includes('voice-director'));

  const mixed = selectSpecialistRoles('3D Blender product shot with Hinglish narration and VFX mask', { maxRoles: 8 });
  assert.ok(mixed.includes('3d-specialist'));
  assert.ok(mixed.includes('vfx-specialist'));
  assert.ok(mixed.includes('voice-director'));
  assert.ok(mixed.includes('narration'));
  assert.ok(mixed.includes('audio-qa'));
});

test('runAgentDag runs independent tasks in parallel, enforces deps/locks, retries malformed output, forbids self-approval, and persists state', async () => {
  const storeDir = await mkdtemp(path.join(os.tmpdir(), 'ms-p4-dag-'));
  try {
    let activeNow = 0;
    let maxParallel = 0;
    let lockOverlap = false;
    let inLock = false;
    let badOnce = false;
    const events = [];

    const tasks = [
      { id: 't-script', agentId: 'motion-director', dependsOn: [] },
      { id: 't-visual', agentId: 'motion-designer', dependsOn: [] },
      { id: 't-qa', agentId: 'quality-reviewer', dependsOn: ['t-script', 't-visual'] }
    ];

    const res = await runAgentDag({
      runId: 'dag-test-1',
      projectId: 'p1',
      tasks,
      storeDir,
      maxConcurrent: 2,
      maxRetries: 1,
      onEvent: e => events.push(e),
      executor: async ({ task, dependencyOutputs, canSelfApprove, withProjectLock }) => {
        assert.equal(canSelfApprove, false, 'child agents must never self-approve');
        activeNow += 1;
        maxParallel = Math.max(maxParallel, activeNow);
        try {
          if (task.id === 't-visual' && !badOnce) {
            badOnce = true;
            return { invalid: true }; // malformed output triggers bounded retry
          }
          await withProjectLock(async () => {
            if (inLock) lockOverlap = true;
            inLock = true;
            await new Promise(r => setTimeout(r, 25));
            inLock = false;
          });
          await new Promise(r => setTimeout(r, 30));
          if (task.id === 't-qa') {
            assert.equal(dependencyOutputs['t-script'].status, 'completed');
            assert.equal(dependencyOutputs['t-visual'].status, 'completed');
          }
          return {
            taskId: task.id,
            agentId: task.agentId,
            status: 'completed',
            summary: `${task.id} done`,
            decisions: [], artifacts: [], evidence: [], risks: [], blockers: [], recommendedNextTasks: [], toolReceipts: []
          };
        } finally {
          activeNow -= 1;
        }
      }
    });

    assert.equal(res.run.status, 'completed');
    assert.equal(maxParallel, 2, 'independent tasks must run concurrently');
    assert.equal(lockOverlap, false, 'project mutation lock must serialize writes');
    assert.equal(res.run.tasks['t-visual'].attempts, 2);
    assert.ok(events.some(e => e.event === 'agent.spawned'));
    assert.ok(events.some(e => e.event === 'agent.completed'));

    const persisted = await loadAgentRun(storeDir, 'dag-test-1');
    assert.equal(persisted.status, 'completed');
    assert.equal(validateAgentTaskOutput({}, { taskId: 'x', agentId: 'y' }).valid, false);
  } finally {
    await rm(storeDir, { recursive: true, force: true });
  }
});

test('runAgentDag propagates parent cancellation and enforces maxAgents / maxDepth / cycle guards', async () => {
  await assert.rejects(
    () => runAgentDag({ tasks: [{ id: 'a', agentId: 'motion-director', dependsOn: ['b'] }, { id: 'b', agentId: 'motion-designer', dependsOn: ['a'] }], executor: async () => ({}) }),
    /cycle/
  );
  await assert.rejects(
    () => runAgentDag({ tasks: [{ id: 'a', agentId: 'motion-director', depth: 3 }], maxDepth: 2, executor: async () => ({}) }),
    /maxDepth/
  );

  const ctrl = new AbortController();
  const res = await runAgentDag({
    tasks: [
      { id: 'slow', agentId: 'motion-designer', dependsOn: [] },
      { id: 'after', agentId: 'quality-reviewer', dependsOn: ['slow'] }
    ],
    signal: ctrl.signal,
    executor: async ({ signal }) => {
      setTimeout(() => ctrl.abort(new Error('Stop all')), 20);
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }
  });
  assert.equal(res.run.status, 'cancelled');
  assert.equal(res.run.tasks.slow.status, 'cancelled');
  assert.equal(res.run.tasks.after.status, 'cancelled');
});
