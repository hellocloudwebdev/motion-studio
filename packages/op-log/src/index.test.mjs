import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOpLog } from './index.mjs';

test('op-log persists operations across restarts, tracks undoable & unknown-outcome ops, and streams events', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-oplog-'));
  const dbPath = path.join(dir, 'op-log.sqlite');
  try {
    const events = [];
    const log1 = createOpLog({ dbPath });
    const unsub = log1.subscribe(evt => events.push(evt));

    const op1 = log1.recordOp({
      projectId: 'orbit',
      app: 'effectcraft',
      intentLabel: 'Add card 1 with spring entrance',
      toolName: 'batch',
      args: { atomic: true, steps: [{ command: 'layer.newSolid', params: {} }] },
      risk: 'mutate',
      approvedBy: 'producer',
      status: 'running',
      historyStateBefore: 's-0'
    });
    assert.equal(op1.seq, 1);
    assert.equal(op1.status, 'running');
    assert.match(op1.argsSha256, /^[a-f0-9]{64}$/);

    const updated1 = log1.updateOp(op1.opId, { status: 'succeeded', historyStateAfter: 's-1', result: { ok: true } });
    assert.equal(updated1.historyStateAfter, 's-1');
    assert.equal(log1.getLatestUndoableOp({ projectId: 'orbit', app: 'effectcraft' }).opId, op1.opId);

    const op2 = log1.recordOp({
      projectId: 'orbit',
      app: 'effectcraft',
      intentLabel: 'Apply glow to card 1',
      toolName: 'batch',
      args: { atomic: true, steps: [{ command: 'effect.apply', params: {} }] },
      risk: 'mutate',
      status: 'unknown_outcome',
      error: 'Connection dropped'
    });
    assert.equal(log1.findUnknownOutcomeOps({ projectId: 'orbit', app: 'effectcraft' }).length, 1);
    assert.equal(log1.findUnknownOutcomeOps({ projectId: 'orbit', app: 'effectcraft' })[0].opId, op2.opId);

    log1.setPaused('orbit', 'effectcraft', true);
    log1.setLastHistoryState('orbit', 'effectcraft', 's-1');
    assert.equal(log1.isPaused('orbit', 'effectcraft'), true);
    assert.ok(events.length >= 4, 'subscribers receive live op and state events');

    unsub();
    log1.close();

    // Reopen from SQLite file and confirm full persistence
    const log2 = createOpLog({ dbPath });
    try {
      const ops = log2.listOps({ projectId: 'orbit' });
      assert.equal(ops.length, 2);
      assert.equal(ops[0].intentLabel, 'Add card 1 with spring entrance');
      assert.equal(ops[1].status, 'unknown_outcome');
      const state = log2.getSessionState('orbit', 'effectcraft');
      assert.equal(state.paused, true);
      assert.equal(state.lastHistoryStateId, 's-1');

      log2.updateOp(op1.opId, { status: 'undone' });
      assert.equal(log2.getLatestUndoableOp({ projectId: 'orbit', app: 'effectcraft' }), null);
      assert.ok(log2.getOp(op1.opId).undoneAt);
    } finally {
      log2.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
