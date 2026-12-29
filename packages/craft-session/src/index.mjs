import { createHash, randomUUID } from 'node:crypto';
import {
  authorizeMcpToolCall,
  connectCraftMcp,
  resolveApprovalPublicKey
} from '../../craft-mcp-client/src/index.mjs';

// Persistent live session broker for EffectCraft and FilmCraft.
// Design rules:
//   - One long-lived MCP connection per (projectId, app).
//   - Strict serial writer queue (one writer at a time).
//   - One creative intent = one atomic batch (`batch` on EffectCraft,
//     `command_batch` on FilmCraft).
//   - Never overwrite user edits: capture state id before/after each mutation;
//     undo and resume re-read the live project and refuse blind overwrites.
//   - Unknown outcome is NOT failure: transport drops/timeouts during a
//     mutation mark the op `unknown_outcome`, block subsequent mutations, and
//     never auto-retry until `reconcile()` inspects the live project.

const CRAFT_APPS = new Set(['effectcraft', 'filmcraft']);
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;

function assertProjectAndApp(projectId, app) {
  if (typeof projectId !== 'string' || !PROJECT_ID_PATTERN.test(projectId)) {
    throw new Error('projectId must match /^[a-zA-Z0-9_-]{1,80}$/.');
  }
  if (!CRAFT_APPS.has(app)) throw new Error('app must be effectcraft or filmcraft.');
}

function parseMcpToolPayload(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  const textPart = content.find(item => item?.type === 'text' && typeof item.text === 'string');
  let data = null;
  if (textPart) {
    try { data = JSON.parse(textPart.text); } catch { data = { text: textPart.text }; }
  }
  const imagePart = content.find(item => item?.type === 'image' && typeof item.data === 'string');
  return {
    isError: Boolean(result?.isError),
    data,
    text: textPart?.text ?? null,
    image: imagePart ? { mimeType: imagePart.mimeType || 'image/png', base64: imagePart.data } : null
  };
}

function isTransportOrTimeoutError(error) {
  const msg = String(error?.message || error || '');
  const code = String(error?.code || '');
  return (
    code === 'EPIPE' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'ERR_STREAM_DESTROYED' ||
    /closed|disconnect|broken pipe|timed?\s*out|timeout|transport|eof|abort|connection lost/i.test(msg)
  );
}

function extractHistoryStateId(app, inspection) {
  if (!inspection || typeof inspection !== 'object') return null;
  if (app === 'effectcraft') {
    const states = Array.isArray(inspection.states) ? inspection.states : null;
    if (states) {
      const current = states.find(s => s?.current === true)
        || (inspection.current !== undefined ? states.find(s => s?.id === inspection.current || s?.index === inspection.current) : null);
      if (current?.id !== undefined && current?.id !== null) return String(current.id);
      if (current?.index !== undefined && current?.index !== null) return String(current.index);
    }
    if (inspection.current !== undefined && inspection.current !== null) return String(inspection.current);
    if (inspection.stateId !== undefined && inspection.stateId !== null) return String(inspection.stateId);
    if (inspection.revision !== undefined && inspection.revision !== null) return String(inspection.revision);
  } else {
    if (inspection.revision !== undefined && inspection.revision !== null) return 'rev:' + String(inspection.revision);
    if (inspection.historyStateId !== undefined && inspection.historyStateId !== null) return String(inspection.historyStateId);
  }
  return 'sha:' + createHash('sha256').update(JSON.stringify(inspection)).digest('hex').slice(0, 16);
}

export function normalizeIntentBatchToolCall(app, { label, steps, atomic = true, stopOnError = true } = {}) {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 500) {
    throw new Error('Intent batch requires 1 to 500 steps.');
  }
  const normalizedSteps = steps.map((step, idx) => {
    const id = step?.command || step?.id;
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('Batch step ' + (idx + 1) + ' is missing a command/id string.');
    }
    const params = step?.params && typeof step.params === 'object' && !Array.isArray(step.params) ? step.params : {};
    return app === 'effectcraft' ? { command: id.trim(), params } : { id: id.trim(), params };
  });
  if (app === 'effectcraft') {
    return {
      toolName: 'batch',
      args: {
        atomic: atomic !== false,
        label: String(label || 'AI batch').slice(0, 120),
        steps: normalizedSteps
      }
    };
  }
  return {
    toolName: 'command_batch',
    args: {
      stop_on_error: stopOnError !== false,
      steps: normalizedSteps
    }
  };
}

export function createCraftSession({
  projectId,
  app,
  opLog,
  mode = 'live',
  bridge = null,
  command = undefined,
  readRoots = undefined,
  writeRoots = undefined,
  autosave = false,
  approvalPublicKey = null,
  consumedApprovals = new Set(),
  env = process.env,
  connectImpl = connectCraftMcp,
  callTimeoutMs = 60_000,
  onEvent = () => {}
} = {}) {
  assertProjectAndApp(projectId, app);
  if (!opLog) throw new Error('opLog is required for CraftSession.');

  let connection = null;
  let connectingPromise = null;
  let connected = false;
  let lastError = null;
  let lastProjectPath = opLog.getSessionState(projectId, app).lastProjectPath || null;
  let writerTail = Promise.resolve();
  let queueDepth = 0;
  const resumeWaiters = [];

  function emit(evt) {
    try { onEvent({ projectId, app, ...evt }); } catch { /* listeners never break writer queue */ }
  }

  function isPaused() {
    return opLog.isPaused(projectId, app);
  }

  function waitIfPaused(opId) {
    if (!isPaused()) return Promise.resolve();
    if (opId) opLog.updateOp(opId, { status: 'paused' });
    return new Promise(resolve => {
      resumeWaiters.push(resolve);
    });
  }

  function wakePauseWaiters() {
    while (resumeWaiters.length > 0 && !isPaused()) {
      const resolve = resumeWaiters.shift();
      resolve();
    }
  }

  function runWithTimeout(promise, timeoutMs = callTimeoutMs) {
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error('Craft session call timed out after ' + timeoutMs + 'ms.');
        err.code = 'ETIMEDOUT';
        reject(err);
      }, timeoutMs);
      timer.unref?.();
    });
    return Promise.race([promise, timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  function enqueueWrite(task) {
    queueDepth += 1;
    const next = writerTail.then(task, task);
    writerTail = next.finally(() => {
      queueDepth = Math.max(0, queueDepth - 1);
      emit({ type: 'queue', queueDepth });
    });
    emit({ type: 'queue', queueDepth });
    return next;
  }

  async function ensureConnected({ connectMode = mode, connectBridge = bridge, projectPath = lastProjectPath } = {}) {
    if (connected && connection) return connection;
    if (connectingPromise) return connectingPromise;
    connectingPromise = (async () => {
      try {
        const conn = await connectImpl({
          app,
          mode: connectMode,
          allowEdits: true, // Every call still passes Ed25519 human-signed approval check.
          command,
          bridge: connectBridge,
          autosave: Boolean(autosave && connectMode === 'headless' && app === 'effectcraft'),
          whenClosed: 'error',
          readRoots,
          writeRoots,
          approvalPublicKey: resolveApprovalPublicKey(approvalPublicKey, env),
          consumedApprovals,
          env
        });
        connection = conn;
        connected = true;
        lastError = null;
        if (projectPath) {
          lastProjectPath = projectPath;
          opLog.patchSessionState(projectId, app, { lastProjectPath: projectPath });
        }
        emit({ type: 'connected', mode: conn.mode, bridge: conn.bridge ?? null });
        return conn;
      } catch (error) {
        connected = false;
        connection = null;
        lastError = error?.message || String(error);
        emit({ type: 'disconnected', error: lastError });
        throw error;
      } finally {
        connectingPromise = null;
      }
    })();
    return connectingPromise;
  }

  async function disconnect() {
    const prev = connection;
    connection = null;
    connected = false;
    if (prev) {
      await prev.close().catch(() => {});
    }
    emit({ type: 'disconnected', error: null });
    return status();
  }

  async function inspectState() {
    const conn = await ensureConnected();
    const readTool = app === 'effectcraft' ? 'history' : 'project_inspect';
    const raw = await runWithTimeout(conn.callTool(readTool, {}));
    const parsed = parseMcpToolPayload(raw);
    if (parsed.isError) {
      // Fallback to doc_inspect on older surfaces if primary inspect tool errors.
      const fallbackRaw = await runWithTimeout(conn.callTool('doc_inspect', {}));
      const fallback = parseMcpToolPayload(fallbackRaw);
      const stateId = extractHistoryStateId(app, fallback.data);
      return { toolName: 'doc_inspect', data: fallback.data, stateId, raw: fallback };
    }
    const stateId = extractHistoryStateId(app, parsed.data);
    return { toolName: readTool, data: parsed.data, stateId, raw: parsed };
  }

  async function renderPreviewFrame({ comp = undefined, time = undefined, times = undefined, columns = undefined, labels = undefined, seconds = undefined, maxSide = 960, transparent = false } = {}) {
    const conn = await ensureConnected();
    const useContactSheet = app === 'effectcraft' && Array.isArray(times) && times.length > 0;
    const args = app === 'effectcraft'
      ? {
        inline: true,
        max_side: maxSide,
        ...(comp !== undefined ? { comp } : {}),
        ...(useContactSheet
          ? { times: times.slice(0, 64), ...(columns !== undefined ? { columns } : {}), ...(labels !== undefined ? { labels } : {}) }
          : (time !== undefined ? { time } : {})),
        ...(transparent ? { transparent: true } : {})
      }
      : {
        max_side: maxSide,
        ...(seconds !== undefined ? { seconds } : (time !== undefined ? { seconds: time } : {}))
      };
    const raw = await runWithTimeout(conn.callTool('render_frame', args));
    const parsed = parseMcpToolPayload(raw);
    if (parsed.isError) {
      throw new Error(parsed.text || 'render_frame failed.');
    }
    return {
      ok: true,
      app,
      projectId,
      mimeType: parsed.image?.mimeType || 'image/png',
      base64: parsed.image?.base64 || null,
      metadata: parsed.data,
      capturedAt: new Date().toISOString()
    };
  }

  async function reconcileAfterUnknownOutcome() {
    const unknowns = opLog.findUnknownOutcomeOps({ projectId, app });
    const snapshot = await inspectState();
    const reconciled = [];
    for (const op of unknowns) {
      const updated = opLog.updateOp(op.opId, {
        status: 'reconciled',
        result: {
          reconciledAt: new Date().toISOString(),
          note: 'Inspected live project after dropped/timed-out reply; verify whether intent landed before re-issuing.',
          inspectedTool: snapshot.toolName,
          inspectedStateId: snapshot.stateId,
          inspected: snapshot.data
        }
      });
      reconciled.push(updated);
    }
    opLog.setLastHistoryState(projectId, app, snapshot.stateId);
    emit({ type: 'reconciled', count: reconciled.length, stateId: snapshot.stateId });
    return { ok: true, reconciledCount: reconciled.length, reconciled, currentStateId: snapshot.stateId, snapshot: snapshot.data };
  }

  async function callMutatingTool({
    toolName,
    args = {},
    intentLabel,
    approval = null,
    runId = randomUUID(),
    sessionId = null,
    verifyFrame = false,
    frameOptions = {}
  }) {
    // 1. Pre-flight authorization check (deny by default BEFORE touching the queue or engine).
    const pubKey = resolveApprovalPublicKey(approvalPublicKey, env);
    const policy = authorizeMcpToolCall({
      serverId: app,
      toolName,
      args,
      approval,
      projectId,
      runId,
      publicKey: pubKey,
      env,
      consumedApprovals,
      consume: false,
      readOnly: false
    });
    if (!policy.allowed) {
      const deniedOp = opLog.recordOp({
        projectId,
        sessionId,
        app,
        intentLabel: intentLabel || toolName,
        toolName,
        args,
        risk: policy.risk,
        status: 'denied',
        error: policy.reason
      });
      const err = new Error(policy.reason);
      err.code = 'APPROVAL_DENIED';
      err.opId = deniedOp.opId;
      err.risk = policy.risk;
      err.guidance = policy.guidance || null;
      throw err;
    }

    const op = opLog.recordOp({
      projectId,
      sessionId,
      app,
      intentLabel: intentLabel || toolName,
      toolName,
      args,
      risk: policy.risk,
      approvalId: policy.approvalId,
      approvedBy: policy.approvedBy,
      status: isPaused() ? 'paused' : 'pending'
    });

    return enqueueWrite(async () => {
      // Wait cleanly if session is paused (user can inspect/edit freely while paused).
      await waitIfPaused(op.opId);

      // Never retry or proceed blindly past an uninspected unknown outcome!
      const unknowns = opLog.findUnknownOutcomeOps({ projectId, app });
      if (unknowns.length > 0) {
        const msg = 'Previous mutation has unknown outcome (' + unknowns.map(u => u.opId).join(', ') + '). Run reconcile() to inspect the project before issuing new edits.';
        opLog.updateOp(op.opId, { status: 'failed', error: msg });
        const err = new Error(msg);
        err.code = 'UNKNOWN_OUTCOME_PENDING';
        err.opId = op.opId;
        err.unknownOps = unknowns;
        throw err;
      }

      const conn = await ensureConnected();
      let before = null;
      try {
        before = await inspectState();
      } catch {
        // Best-effort snapshot before mutation; connection failures surface below.
      }
      const prevRecordedState = opLog.getSessionState(projectId, app).lastHistoryStateId;
      const userDrift = Boolean(prevRecordedState && before?.stateId && prevRecordedState !== before.stateId);

      opLog.updateOp(op.opId, {
        status: 'running',
        historyStateBefore: before?.stateId ?? null
      });

      let rawResult;
      try {
        // Actual execution consumes the single-use Ed25519 approval inside conn.callTool.
        rawResult = await runWithTimeout(conn.callTool(toolName, args, {
          approval,
          projectId,
          runId,
          publicKey: pubKey
        }));
      } catch (error) {
        if (error?.code === 'APPROVAL_DENIED') {
          opLog.updateOp(op.opId, { status: 'denied', error: error.message });
          throw error;
        }
        if (isTransportOrTimeoutError(error)) {
          // CRITICAL RULE: Unknown outcome is NOT failure. Never auto-retry!
          connected = false;
          connection = null;
          lastError = error.message;
          const updated = opLog.updateOp(op.opId, {
            status: 'unknown_outcome',
            error: 'Connection dropped or timed out; mutation outcome is unknown. Inspect project before retrying. (' + error.message + ')'
          });
          emit({ type: 'disconnected', error: lastError });
          const err = new Error(updated.error);
          err.code = 'UNKNOWN_OUTCOME';
          err.opId = op.opId;
          err.op = updated;
          throw err;
        }
        opLog.updateOp(op.opId, { status: 'failed', error: error?.message || String(error) });
        throw error;
      }

      const parsed = parseMcpToolPayload(rawResult);
      let after = null;
      try {
        after = await inspectState();
      } catch { /* keep before state if follow-up inspect drops */ }
      if (after?.stateId) {
        opLog.setLastHistoryState(projectId, app, after.stateId);
      }

      let preview = null;
      if (verifyFrame && !parsed.isError) {
        try { preview = await renderPreviewFrame(frameOptions); } catch { /* preview optional */ }
      }

      const finalStatus = parsed.isError ? 'failed' : 'succeeded';
      const updated = opLog.updateOp(op.opId, {
        status: finalStatus,
        historyStateAfter: after?.stateId ?? null,
        result: {
          toolResult: parsed.data,
          ...(userDrift ? { externalDriftDetectedBeforeOp: { previousAiState: prevRecordedState, observedBeforeState: before?.stateId } } : {}),
          ...(preview ? { previewCapturedAt: preview.capturedAt, previewMimeType: preview.mimeType } : {})
        },
        error: parsed.isError ? (parsed.text || 'Tool reported an error.') : null
      });
      return {
        ok: !parsed.isError,
        op: updated,
        result: parsed.data,
        externalDriftDetected: userDrift,
        preview
      };
    });
  }

  async function runIntentBatch({
    label,
    steps,
    approval = null,
    runId = randomUUID(),
    sessionId = null,
    atomic = true,
    stopOnError = true,
    verifyFrame = false,
    frameOptions = {}
  } = {}) {
    const normalized = normalizeIntentBatchToolCall(app, { label, steps, atomic, stopOnError });
    return callMutatingTool({
      toolName: normalized.toolName,
      args: normalized.args,
      intentLabel: label || normalized.toolName,
      approval,
      runId,
      sessionId,
      verifyFrame,
      frameOptions
    });
  }

  async function undoLastAiStep({ expectStateId = null, approval = null, runId = randomUUID(), sessionId = null } = {}) {
    return enqueueWrite(async () => {
      const target = opLog.getLatestUndoableOp({ projectId, app });
      if (!target) {
        return { ok: false, reason: 'No undoable AI step recorded for this session.' };
      }
      const conn = await ensureConnected();
      const current = await inspectState();
      const expected = expectStateId ?? target.historyStateAfter;
      // Never overwrite user edits: verify live history state matches what the AI step left behind!
      if (expected && current.stateId && String(current.stateId) !== String(expected)) {
        return {
          ok: false,
          conflict: true,
          reason: 'Project was modified outside the AI session after "' + target.intentLabel + '". Refusing blind undo so your edits survive.',
          targetOpId: target.opId,
          expectedStateId: String(expected),
          currentStateId: String(current.stateId)
        };
      }
      // EffectCraft 0.27.0 resets history ids after file.newProject; verify
      // the target state still exists before issuing history.goto.
      if (app === 'effectcraft' && Array.isArray(current.data?.states)) {
        const targetExists = current.data.states.some(s => String(s?.id) === String(target.historyStateBefore) || String(s?.index) === String(target.historyStateBefore));
        if (!targetExists) {
          return {
            ok: false,
            reason: 'History state ' + target.historyStateBefore + ' is no longer present in EffectCraft history (likely reset by file.newProject).',
            targetOpId: target.opId,
            currentStateId: current.stateId
          };
        }
      }
      const undoTool = app === 'effectcraft' ? 'history' : 'command_run';
      const undoArgs = app === 'effectcraft'
        ? { goto: /^\d+$/.test(String(target.historyStateBefore)) ? Number(target.historyStateBefore) : target.historyStateBefore }
        : { id: 'edit.undo', params: {} };
      const pubKey = resolveApprovalPublicKey(approvalPublicKey, env);
      const raw = await runWithTimeout(conn.callTool(undoTool, undoArgs, {
        approval,
        projectId,
        runId,
        publicKey: pubKey
      }));
      const parsed = parseMcpToolPayload(raw);
      if (parsed.isError) {
        return { ok: false, reason: parsed.text || 'Undo command failed.', targetOpId: target.opId };
      }
      const after = await inspectState().catch(() => null);
      if (after?.stateId) opLog.setLastHistoryState(projectId, app, after.stateId);
      const undone = opLog.updateOp(target.opId, { status: 'undone' });
      opLog.recordOp({
        projectId,
        sessionId,
        app,
        intentLabel: 'Undo AI step: ' + target.intentLabel,
        toolName: undoTool,
        args: undoArgs,
        risk: 'mutate',
        approvalId: approval?.approvalId ?? null,
        approvedBy: approval?.approvedBy ?? null,
        status: 'succeeded',
        historyStateBefore: current.stateId,
        historyStateAfter: after?.stateId ?? target.historyStateBefore,
        result: { undoneOpId: target.opId }
      });
      return {
        ok: true,
        undoneOp: undone,
        currentStateId: after?.stateId ?? target.historyStateBefore
      };
    });
  }

  function pause() {
    const state = opLog.setPaused(projectId, app, true);
    emit({ type: 'paused', paused: true });
    return state;
  }

  function resume() {
    const state = opLog.setPaused(projectId, app, false);
    wakePauseWaiters();
    emit({ type: 'paused', paused: false });
    return state;
  }

  function status() {
    const persisted = opLog.getSessionState(projectId, app);
    const unknowns = opLog.findUnknownOutcomeOps({ projectId, app });
    return {
      projectId,
      app,
      mode: connection?.mode || mode,
      bridge: connection?.bridge ?? bridge ?? null,
      connected,
      paused: persisted.paused,
      queueDepth,
      lastHistoryStateId: persisted.lastHistoryStateId,
      lastProjectPath: persisted.lastProjectPath,
      unknownOutcomeCount: unknowns.length,
      unknownOutcomeOps: unknowns.map(u => ({ opId: u.opId, intentLabel: u.intentLabel, createdAt: u.createdAt })),
      lastError
    };
  }

  return {
    projectId,
    app,
    ensureConnected,
    disconnect,
    inspectState,
    renderPreviewFrame,
    reconcileAfterUnknownOutcome,
    callMutatingTool,
    runIntentBatch,
    undoLastAiStep,
    pause,
    resume,
    status
  };
}

export function createCraftSessionBroker({
  opLog,
  approvalPublicKey = null,
  env = process.env,
  connectImpl = connectCraftMcp,
  onEvent = () => {}
} = {}) {
  if (!opLog) throw new Error('opLog is required for CraftSessionBroker.');
  const sessions = new Map();
  const consumedApprovals = new Set();

  function keyOf(projectId, app) {
    assertProjectAndApp(projectId, app);
    return projectId + ':' + app;
  }

  function getSession(projectId, app, options = {}) {
    const key = keyOf(projectId, app);
    if (!sessions.has(key)) {
      const session = createCraftSession({
        projectId,
        app,
        opLog,
        approvalPublicKey,
        consumedApprovals,
        env,
        connectImpl,
        onEvent,
        ...options
      });
      sessions.set(key, session);
    }
    return sessions.get(key);
  }

  function listSessions() {
    return [...sessions.values()].map(s => s.status());
  }

  async function closeAll() {
    await Promise.all([...sessions.values()].map(s => s.disconnect().catch(() => {})));
    sessions.clear();
  }

  return { getSession, listSessions, closeAll, consumedApprovals };
}
