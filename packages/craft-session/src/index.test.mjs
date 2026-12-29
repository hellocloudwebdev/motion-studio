import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizeMcpToolCall,
  createCraftOperationApproval,
  generateApprovalKeyPair
} from '../../craft-mcp-client/src/index.mjs';
import { createOpLog } from '../../op-log/src/index.mjs';
import { createCraftSession, createCraftSessionBroker, normalizeIntentBatchToolCall } from './index.mjs';

const KEYS = generateApprovalKeyPair();

function makeMockConnection({ app = 'effectcraft', onMutate = null, historyStates = ['s-0'] } = {}) {
  let activeStateIdx = 0;
  let states = [...historyStates];
  let inFlight = 0;
  let maxConcurrency = 0;
  const consumed = new Set();
  const calls = [];

  return {
    calls,
    getMaxConcurrency: () => maxConcurrency,
    pushExternalEdit: label => {
      states.push(label);
      activeStateIdx = states.length - 1;
    },
    getCurrentState: () => states[activeStateIdx],
    async connect() {
      return {
        app,
        mode: 'live',
        bridge: '9877',
        async callTool(name, args = {}, options = {}) {
          const auth = authorizeMcpToolCall({
            serverId: app,
            toolName: name,
            args,
            approval: options.approval ?? null,
            projectId: options.projectId ?? null,
            runId: options.runId ?? null,
            publicKey: KEYS.publicKeyPem,
            consumedApprovals: consumed,
            consume: true
          });
          if (!auth.allowed) {
            const err = new Error(auth.reason);
            err.code = 'APPROVAL_DENIED';
            throw err;
          }
          calls.push({ name, args });
          if (name === 'history' && args.goto === undefined) {
            return { content: [{ type: 'text', text: JSON.stringify({ current: states[activeStateIdx], states: states.map((id, index) => ({ index, id, current: index === activeStateIdx })) }) }] };
          }
          if (name === 'render_frame') {
            return { content: [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }] };
          }
          if (name === 'history' && args.goto !== undefined) {
            const idx = states.findIndex(s => s === String(args.goto));
            if (idx >= 0) activeStateIdx = idx;
            return { content: [{ type: 'text', text: JSON.stringify({ current: states[activeStateIdx] }) }] };
          }
          inFlight += 1;
          maxConcurrency = Math.max(maxConcurrency, inFlight);
          try {
            if (onMutate) {
              const out = await onMutate(name, args);
              if (out) return out;
            }
            const nextState = 's-' + states.length;
            states.push(nextState);
            activeStateIdx = states.length - 1;
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true, state: nextState }) }] };
          } finally {
            inFlight -= 1;
          }
        },
        async close() {}
      };
    }
  };
}

test('normalizeIntentBatchToolCall wraps intents into EffectCraft atomic batch or FilmCraft command_batch', () => {
  const ec = normalizeIntentBatchToolCall('effectcraft', { label: 'Add card 1', steps: [{ id: 'layer.newSolid', params: { name: 'Card' } }] });
  assert.equal(ec.toolName, 'batch');
  assert.equal(ec.args.atomic, true);
  assert.equal(ec.args.label, 'Add card 1');
  assert.deepEqual(ec.args.steps, [{ command: 'layer.newSolid', params: { name: 'Card' } }]);

  const fc = normalizeIntentBatchToolCall('filmcraft', { steps: [{ command: 'markers.add', params: { name: 'Hit' } }] });
  assert.equal(fc.toolName, 'command_batch');
  assert.equal(fc.args.stop_on_error, true);
  assert.deepEqual(fc.args.steps, [{ id: 'markers.add', params: { name: 'Hit' } }]);
});

test('craft-session serializes concurrent writes, enforces approvals, pauses/resumes, and captures preview frames', async () => {
  const opLog = createOpLog({ dbPath: ':memory:' });
  const mock = makeMockConnection({
    onMutate: async () => { await new Promise(r => setTimeout(r, 25)); return null; }
  });
  const session = createCraftSession({
    projectId: 'orbit',
    app: 'effectcraft',
    opLog,
    approvalPublicKey: KEYS.publicKeyPem,
    connectImpl: () => mock.connect()
  });
  try {
    // Missing approval denied before entering queue
    await assert.rejects(
      () => session.runIntentBatch({ label: 'Sneaky', steps: [{ command: 'layer.newSolid' }], runId: 'r0' }),
      /approval/i
    );
    assert.equal(opLog.listOps({ projectId: 'orbit' })[0].status, 'denied');

    // Two concurrent approved batches execute strictly serially (maxConcurrency === 1)
    const steps1 = [{ command: 'layer.newSolid', params: { name: 'A' } }];
    const steps2 = [{ command: 'layer.newSolid', params: { name: 'B' } }];
    const args1 = normalizeIntentBatchToolCall('effectcraft', { label: 'Batch A', steps: steps1 }).args;
    const args2 = normalizeIntentBatchToolCall('effectcraft', { label: 'Batch B', steps: steps2 }).args;
    const app1 = createCraftOperationApproval({ projectId: 'orbit', runId: 'r1', app: 'effectcraft', toolName: 'batch', args: args1, approvedBy: 'producer', privateKey: KEYS.privateKeyPem });
    const app2 = createCraftOperationApproval({ projectId: 'orbit', runId: 'r2', app: 'effectcraft', toolName: 'batch', args: args2, approvedBy: 'producer', privateKey: KEYS.privateKeyPem });

    const [res1, res2] = await Promise.all([
      session.runIntentBatch({ label: 'Batch A', steps: steps1, approval: app1, runId: 'r1', verifyFrame: true }),
      session.runIntentBatch({ label: 'Batch B', steps: steps2, approval: app2, runId: 'r2' })
    ]);
    assert.equal(res1.ok, true);
    assert.equal(res2.ok, true);
    assert.equal(mock.getMaxConcurrency(), 1, 'writer queue must never overlap mutations');
    assert.equal(res1.preview.mimeType, 'image/png');
    assert.equal(res1.preview.base64, 'iVBORw0KGgo=');

    // Pause blocks a queued mutation until resume()
    session.pause();
    const steps3 = [{ command: 'layer.newSolid', params: { name: 'C' } }];
    const args3 = normalizeIntentBatchToolCall('effectcraft', { label: 'Batch C', steps: steps3 }).args;
    const app3 = createCraftOperationApproval({ projectId: 'orbit', runId: 'r3', app: 'effectcraft', toolName: 'batch', args: args3, approvedBy: 'producer', privateKey: KEYS.privateKeyPem });
    const pausedPromise = session.runIntentBatch({ label: 'Batch C', steps: steps3, approval: app3, runId: 'r3' });
    await new Promise(r => setTimeout(r, 20));
    const latest = opLog.listOps({ projectId: 'orbit' }).at(-1);
    assert.equal(latest.status, 'paused');
    session.resume();
    const res3 = await pausedPromise;
    assert.equal(res3.ok, true);
  } finally {
    await session.disconnect();
    opLog.close();
  }
});

test('craft-session refuses blind undo when user modified the project, and undoes cleanly when state matches', async () => {
  const opLog = createOpLog({ dbPath: ':memory:' });
  const mock = makeMockConnection();
  const session = createCraftSession({
    projectId: 'orbit',
    app: 'effectcraft',
    opLog,
    approvalPublicKey: KEYS.publicKeyPem,
    connectImpl: () => mock.connect()
  });
  try {
    const steps = [{ command: 'layer.newText', params: { text: 'Hello' } }];
    const batchArgs = normalizeIntentBatchToolCall('effectcraft', { label: 'Add title', steps }).args;
    const batchApproval = createCraftOperationApproval({ projectId: 'orbit', runId: 'r-add', app: 'effectcraft', toolName: 'batch', args: batchArgs, approvedBy: 'producer', privateKey: KEYS.privateKeyPem });
    const added = await session.runIntentBatch({ label: 'Add title', steps, approval: batchApproval, runId: 'r-add' });
    assert.equal(added.ok, true);

    // Simulate user moving a layer in the open window
    mock.pushExternalEdit('user-move-1');
    const undoArgs = { goto: 's-0' };
    const undoApproval = createCraftOperationApproval({ projectId: 'orbit', runId: 'r-undo-1', app: 'effectcraft', toolName: 'history', args: undoArgs, approvedBy: 'producer', privateKey: KEYS.privateKeyPem });
    const refused = await session.undoLastAiStep({ approval: undoApproval, runId: 'r-undo-1' });
    assert.equal(refused.ok, false);
    assert.equal(refused.conflict, true);
    assert.equal(mock.getCurrentState(), 'user-move-1', 'user edit must survive refused undo');

    // Now test matching undo state
    const undoApproval2 = createCraftOperationApproval({ projectId: 'orbit', runId: 'r-undo-2', app: 'effectcraft', toolName: 'history', args: undoArgs, approvedBy: 'producer', privateKey: KEYS.privateKeyPem });
    const forcedMatch = await session.undoLastAiStep({ expectStateId: 'user-move-1', approval: undoApproval2, runId: 'r-undo-2' });
    assert.equal(forcedMatch.ok, true);
    assert.equal(mock.getCurrentState(), 's-0');
  } finally {
    await session.disconnect();
    opLog.close();
  }
});

test('craft-session marks dropped mutation as unknown_outcome, never auto-retries, and blocks further edits until reconciled', async () => {
  const opLog = createOpLog({ dbPath: ':memory:' });
  let attempts = 0;
  const mock = makeMockConnection({
    onMutate: async () => {
      attempts += 1;
      if (attempts === 1) {
        const err = new Error('transport disconnected');
        err.code = 'EPIPE';
        throw err;
      }
      return null;
    }
  });
  const broker = createCraftSessionBroker({
    opLog,
    approvalPublicKey: KEYS.publicKeyPem,
    connectImpl: () => mock.connect()
  });
  const session = broker.getSession('orbit', 'effectcraft');
  try {
    const steps1 = [{ command: 'layer.newSolid', params: { name: 'Risky' } }];
    const args1 = normalizeIntentBatchToolCall('effectcraft', { label: 'Risky op', steps: steps1 }).args;
    const app1 = createCraftOperationApproval({ projectId: 'orbit', runId: 'r1', app: 'effectcraft', toolName: 'batch', args: args1, approvedBy: 'producer', privateKey: KEYS.privateKeyPem });
    await assert.rejects(() => session.runIntentBatch({ label: 'Risky op', steps: steps1, approval: app1, runId: 'r1' }), /outcome is unknown/i);
    assert.equal(attempts, 1, 'must never automatically retry a mutation after lost reply');
    assert.equal(session.status().unknownOutcomeCount, 1);

    // Subsequent mutation is blocked until reconcile() runs
    const steps2 = [{ command: 'layer.newSolid', params: { name: 'Blocked' } }];
    const args2 = normalizeIntentBatchToolCall('effectcraft', { label: 'Second op', steps: steps2 }).args;
    const app2 = createCraftOperationApproval({ projectId: 'orbit', runId: 'r2', app: 'effectcraft', toolName: 'batch', args: args2, approvedBy: 'producer', privateKey: KEYS.privateKeyPem });
    await assert.rejects(() => session.runIntentBatch({ label: 'Second op', steps: steps2, approval: app2, runId: 'r2' }), /reconcile/i);
    assert.equal(attempts, 1);

    const rec = await session.reconcileAfterUnknownOutcome();
    assert.equal(rec.ok, true);
    assert.equal(rec.reconciledCount, 1);
    assert.equal(session.status().unknownOutcomeCount, 0);

    // Now a fresh approved mutation proceeds
    const app3 = createCraftOperationApproval({ projectId: 'orbit', runId: 'r3', app: 'effectcraft', toolName: 'batch', args: args2, approvedBy: 'producer', privateKey: KEYS.privateKeyPem });
    const afterRec = await session.runIntentBatch({ label: 'Second op', steps: steps2, approval: app3, runId: 'r3' });
    assert.equal(afterRec.ok, true);
    assert.equal(attempts, 2);
  } finally {
    await broker.closeAll();
    opLog.close();
  }
});
