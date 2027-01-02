// Phase 6: Durable ProductionRun state machine, checkpoint persistence,
// event replay, lease reconciliation, paid provider job reconciliation,
// partial IR-hash invalidation, and restart recovery.
// Separate from short-lived chat turns so browser disconnects or runtime
// restarts never lose production truth or duplicate paid jobs.

import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const PRODUCTION_RUN_SCHEMA_VERSION = '1.0.0';

export const PRODUCTION_PIPELINE_STAGES = Object.freeze([
  'queued',
  'briefing',
  'planning',
  'planning_validation',
  'asset_preparation',
  'scene_authoring',
  'project_compilation',
  'project_validation',
  'host_readiness',
  'execution',
  'rendering',
  'technical_qa',
  'visual_qa',
  'repair',
  'editorial_assembly',
  'packaging',
  'delivery_verification',
  'completed'
]);

export const PRODUCTION_SIDE_STATES = Object.freeze([
  'waiting_for_approval',
  'waiting_for_provider',
  'waiting_for_host',
  'paused',
  'cancelling',
  'cancelled',
  'failed'
]);

export const ALL_PRODUCTION_STATES = Object.freeze([
  ...PRODUCTION_PIPELINE_STAGES,
  ...PRODUCTION_SIDE_STATES
]);

const STAGE_INDEX = new Map(PRODUCTION_PIPELINE_STAGES.map((stage, idx) => [stage, idx]));
const TERMINAL_STATES = new Set(['completed', 'cancelled']);
const ACTIVE_LEASE_STATES = new Set(PRODUCTION_PIPELINE_STAGES.filter(s => s !== 'queued' && s !== 'completed'));
const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

function nowIso() {
  return new Date().toISOString();
}

function assertSafeId(value, label = 'id') {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw new Error(`${label} must be 1-80 characters of [a-zA-Z0-9_-].`);
  }
  return value;
}

function redactText(value) {
  return String(value ?? '')
    .replace(/(?:Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:api[_-]?key|token|secret)\s*[:=]\s*['"]?)[^\s'",}]+/gi, '$1[REDACTED]');
}

function sanitizeValue(value, depth = 0) {
  if (depth > 5) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value).slice(0, 2000);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 60).map(item => sanitizeValue(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 60)) {
      if (/(api[_-]?key|authorization|token|secret|password|cookie)/i.test(k)) out[k] = '[REDACTED]';
      else out[k] = sanitizeValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

function runFilePath(runsRoot, runId) {
  return path.join(path.resolve(runsRoot), `${assertSafeId(runId, 'runId')}.json`);
}

async function atomicWriteJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function appendRunEvent(run, type, payload = {}) {
  const nextSeq = (Number.isInteger(run.eventSeq) ? run.eventSeq : 0) + 1;
  run.eventSeq = nextSeq;
  const event = {
    schemaVersion: PRODUCTION_RUN_SCHEMA_VERSION,
    eventId: `${run.runId}:${nextSeq}`,
    seq: nextSeq,
    runId: run.runId,
    sessionId: run.sessionId,
    type,
    ts: nowIso(),
    payload: sanitizeValue(payload)
  };
  if (!Array.isArray(run.events)) run.events = [];
  run.events.push(event);
  if (run.events.length > 500) run.events.splice(0, run.events.length - 500);
  return event;
}

export function createDurableProductionRun({
  runId = `prun-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`,
  sessionId = null,
  projectId = null,
  owner = 'local-user',
  brief = '',
  intent = null,
  projectIrSha256 = null,
  catalogVersion = null,
  budgets = null,
  maxRepairCycles = 2
} = {}) {
  assertSafeId(runId, 'runId');
  const ts = nowIso();
  const run = {
    schemaVersion: PRODUCTION_RUN_SCHEMA_VERSION,
    runId,
    sessionId,
    projectId: projectId ? assertSafeId(projectId, 'projectId') : null,
    owner: String(owner || 'local-user').slice(0, 80),
    brief: redactText(brief).slice(0, 4000),
    intent: intent ? sanitizeValue(intent) : null,
    status: 'queued',
    currentStage: 'queued',
    previousStage: null,
    progress: 0,
    revision: 0,
    projectIrSha256: projectIrSha256 || null,
    catalogVersion: catalogVersion || null,
    maxRepairCycles: Number.isInteger(maxRepairCycles) && maxRepairCycles >= 0 ? maxRepairCycles : 2,
    repairCycles: 0,
    stages: PRODUCTION_PIPELINE_STAGES.map(stage => ({
      stage,
      status: stage === 'queued' ? 'completed' : 'pending',
      attempts: stage === 'queued' ? 1 : 0,
      inputHash: null,
      outputHash: null,
      checkpointRef: null,
      skipReason: null,
      error: null,
      updatedAt: stage === 'queued' ? ts : null
    })),
    approvals: [],
    providerJobs: [],
    renderJobIds: [],
    agentRunIds: [],
    checkpoints: [],
    artifacts: [],
    budgets: budgets ? sanitizeValue(budgets) : { maxRepairCycles },
    usage: { estimatedUsd: 0, actualUsd: 0, providerCalls: 0 },
    lease: null,
    cancelRequested: false,
    cancelReason: null,
    deliveryReceipt: null,
    lastError: null,
    eventSeq: 0,
    events: [],
    createdAt: ts,
    updatedAt: ts,
    startedAt: null,
    completedAt: null
  };
  appendRunEvent(run, 'run.created', { status: 'queued', projectId: run.projectId, brief: run.brief.slice(0, 200) });
  return run;
}

export async function saveDurableRun(runsRoot, run) {
  if (!runsRoot) throw new Error('runsRoot is required to persist a ProductionRun.');
  if (!run?.runId) throw new Error('run.runId is required.');
  run.updatedAt = nowIso();
  await atomicWriteJson(runFilePath(runsRoot, run.runId), run);
  return run;
}

export async function loadDurableRun(runsRoot, runId) {
  if (!runsRoot) return null;
  const file = runFilePath(runsRoot, runId);
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.runId !== runId) {
      throw new Error('Checkpoint payload failed schema sanity check.');
    }
    return parsed;
  } catch (err) {
    // Detect corrupt checkpoint explicitly instead of crashing or silently losing state
    return {
      schemaVersion: PRODUCTION_RUN_SCHEMA_VERSION,
      runId,
      status: 'failed',
      currentStage: 'failed',
      corruptCheckpoint: true,
      recoverable: true,
      lastError: { code: 'CORRUPT_CHECKPOINT', message: `Corrupt ProductionRun checkpoint: ${err.message}`, retryable: true },
      events: [],
      approvals: [],
      providerJobs: [],
      renderJobIds: [],
      stages: [],
      updatedAt: nowIso()
    };
  }
}

export async function listDurableRuns(runsRoot, { projectId = null, status = null } = {}) {
  if (!runsRoot) return [];
  let entries;
  try {
    entries = (await readdir(runsRoot)).filter(name => name.endsWith('.json') && !name.includes('.tmp-'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const name of entries) {
    const id = name.slice(0, -'.json'.length);
    if (!ID_RE.test(id)) continue;
    const run = await loadDurableRun(runsRoot, id);
    if (!run) continue;
    if (projectId && run.projectId !== projectId) continue;
    if (status && run.status !== status) continue;
    out.push(run);
  }
  return out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

export function transitionDurableRun(run, nextState, metadata = {}) {
  if (!ALL_PRODUCTION_STATES.includes(nextState)) {
    throw new Error(`Unsupported ProductionRun state: ${String(nextState)}`);
  }
  if (TERMINAL_STATES.has(run.status) && nextState !== run.status) {
    throw new Error(`Illegal transition from terminal state "${run.status}" to "${nextState}".`);
  }
  if (run.cancelRequested && !['cancelling', 'cancelled', 'paused', 'failed'].includes(nextState)) {
    throw new Error(`Run ${run.runId} has a durable cancel request; cannot advance to "${nextState}".`);
  }
  if (run.status === 'waiting_for_approval' && !['cancelled', 'cancelling', 'failed', 'paused'].includes(nextState)) {
    const hasPending = (run.approvals || []).some(a => a.status === 'pending');
    if (hasPending) {
      throw new Error(`Run ${run.runId} cannot resume to "${nextState}" while approval is still pending.`);
    }
  }
  if (nextState === 'completed') {
    const receipt = metadata.deliveryReceipt || run.deliveryReceipt;
    if (!receipt || receipt.verified !== true || receipt.playable !== true || !/^[a-f0-9]{64}$/i.test(String(receipt.sha256 || ''))) {
      throw new Error('Cannot complete ProductionRun without a verified, playable DeliveryReceipt with SHA-256 checksum.');
    }
  }

  const next = structuredClone(run);
  const ts = nowIso();
  const prevState = next.status;
  const fromIdx = STAGE_INDEX.get(prevState);
  const toIdx = STAGE_INDEX.get(nextState);

  if (toIdx !== undefined) {
    if (fromIdx !== undefined && toIdx > fromIdx + 1) {
      for (let i = fromIdx + 1; i < toIdx; i += 1) {
        const entry = next.stages[i];
        if (entry && entry.status !== 'completed' && entry.status !== 'skipped') {
          if (!metadata.skipReason) {
            throw new Error(`Cannot skip stage "${entry.stage}" without explicit skipReason.`);
          }
          entry.status = 'skipped';
          entry.skipReason = String(metadata.skipReason).slice(0, 400);
          entry.updatedAt = ts;
        }
      }
    }
    if (nextState === 'repair') {
      if (next.repairCycles >= next.maxRepairCycles) {
        throw new Error(`Repair budget exhausted (${next.maxRepairCycles}).`);
      }
      next.repairCycles += 1;
    }
    const targetStage = next.stages.find(s => s.stage === nextState);
    if (targetStage) {
      targetStage.status = nextState === 'completed' ? 'completed' : 'running';
      targetStage.attempts = (targetStage.attempts || 0) + 1;
      if (metadata.inputHash) targetStage.inputHash = metadata.inputHash;
      if (metadata.outputHash) targetStage.outputHash = metadata.outputHash;
      if (metadata.checkpointRef) targetStage.checkpointRef = metadata.checkpointRef;
      targetStage.error = null;
      targetStage.updatedAt = ts;
    }
    if (fromIdx !== undefined && toIdx > fromIdx) {
      const prevStage = next.stages[fromIdx];
      if (prevStage && prevStage.status === 'running') {
        prevStage.status = 'completed';
        if (metadata.previousOutputHash) prevStage.outputHash = metadata.previousOutputHash;
        prevStage.updatedAt = ts;
      }
    }
    next.previousStage = next.currentStage;
    next.currentStage = nextState;
    next.progress = Math.round((toIdx / (PRODUCTION_PIPELINE_STAGES.length - 1)) * 100);
    if (!next.startedAt && nextState !== 'queued') next.startedAt = ts;
  } else if (nextState === 'failed' || nextState === 'cancelled') {
    const activeStage = next.stages.find(s => s.stage === next.currentStage);
    if (activeStage) {
      activeStage.status = nextState === 'failed' ? 'failed' : 'cancelled';
      if (metadata.error) activeStage.error = sanitizeValue(metadata.error);
      activeStage.updatedAt = ts;
    }
    if (nextState === 'failed') next.lastError = metadata.error ? sanitizeValue(metadata.error) : { code: 'RUN_FAILED', message: 'Production run failed.', retryable: true };
  }

  if (metadata.deliveryReceipt) next.deliveryReceipt = sanitizeValue(metadata.deliveryReceipt);
  if (metadata.checkpointRef) {
    next.checkpoints.push({ ref: String(metadata.checkpointRef), stage: next.currentStage, at: ts, inputHash: metadata.inputHash || null, outputHash: metadata.outputHash || null });
    if (next.checkpoints.length > 100) next.checkpoints.splice(0, next.checkpoints.length - 100);
  }
  next.status = nextState;
  next.revision = (Number.isInteger(next.revision) ? next.revision : 0) + 1;
  next.updatedAt = ts;
  if (TERMINAL_STATES.has(nextState)) next.completedAt = ts;
  if (nextState === 'completed') next.lease = null;

  appendRunEvent(next, toIdx !== undefined ? 'production.stage.started' : `run.${nextState}`, {
    from: prevState,
    to: nextState,
    stage: next.currentStage,
    progress: next.progress,
    ...(metadata.skipReason ? { skipReason: metadata.skipReason } : {}),
    ...(metadata.error ? { error: metadata.error } : {})
  });
  if (nextState === 'completed') {
    appendRunEvent(next, 'delivery.ready', { sha256: next.deliveryReceipt?.sha256, path: next.deliveryReceipt?.path });
    appendRunEvent(next, 'run.completed', { progress: 100 });
  }
  return next;
}

export function requestDurableApproval(run, { id, action, target = '', risk = 'external-paid', digest, estimatedUsd = null } = {}) {
  if (!id || !action || !digest) throw new Error('Approval request requires id, action, and canonical digest.');
  const next = structuredClone(run);
  const ts = nowIso();
  next.approvals.push({
    id: String(id),
    action: redactText(action).slice(0, 300),
    target: redactText(target).slice(0, 300),
    risk: String(risk),
    digest: String(digest),
    estimatedUsd: Number.isFinite(estimatedUsd) ? estimatedUsd : null,
    status: 'pending',
    requestedAt: ts,
    resolvedAt: null,
    decisionBy: null
  });
  if (!TERMINAL_STATES.has(next.status)) {
    next.previousStage = next.currentStage;
    next.status = 'waiting_for_approval';
  }
  next.revision += 1;
  next.updatedAt = ts;
  appendRunEvent(next, 'approval.required', { approvalId: id, action, risk, estimatedUsd });
  return next;
}

export function resolveDurableApproval(run, { id, decision, digest, actor = 'user' } = {}) {
  if (actor !== 'user' && actor !== 'operator') {
    throw new Error('Child agents and supervisors cannot approve their own durable approvals.');
  }
  if (!['approved', 'denied', 'expired', 'cancelled'].includes(decision)) {
    throw new Error(`Invalid approval decision: ${decision}`);
  }
  const next = structuredClone(run);
  const record = (next.approvals || []).find(a => a.id === id);
  if (!record) throw new Error(`Approval request not found: ${id}`);
  if (record.digest !== digest) throw new Error('Approval digest mismatch; request invalidated.');
  record.status = decision;
  record.decisionBy = actor;
  record.resolvedAt = nowIso();
  next.revision += 1;
  next.updatedAt = record.resolvedAt;
  appendRunEvent(next, decision === 'expired' ? 'approval.expired' : 'approval.resolved', { approvalId: id, decision, actor });
  return next;
}

export function recordProviderJob(run, { provider, operation, idempotencyKey, externalJobId = null, status = 'submitted', estimatedUsd = 0 } = {}) {
  if (!provider || !idempotencyKey) throw new Error('provider and idempotencyKey are required.');
  const next = structuredClone(run);
  const existing = next.providerJobs.find(j => j.idempotencyKey === idempotencyKey && j.provider === provider);
  if (existing) {
    if (externalJobId) existing.externalJobId = externalJobId;
    existing.status = status;
    existing.updatedAt = nowIso();
    return { run: next, job: structuredClone(existing), deduplicated: true };
  }
  const ts = nowIso();
  const job = {
    provider: String(provider),
    operation: String(operation || 'generate'),
    idempotencyKey: String(idempotencyKey),
    externalJobId: externalJobId ? String(externalJobId) : null,
    status: String(status),
    estimatedUsd: Number.isFinite(estimatedUsd) ? estimatedUsd : 0,
    reconciledAt: null,
    createdAt: ts,
    updatedAt: ts
  };
  next.providerJobs.push(job);
  next.usage.providerCalls = (next.usage.providerCalls || 0) + 1;
  next.usage.estimatedUsd = Number(((next.usage.estimatedUsd || 0) + job.estimatedUsd).toFixed(6));
  next.revision += 1;
  next.updatedAt = ts;
  appendRunEvent(next, 'provider.job.recorded', { provider, operation, idempotencyKey, externalJobId, status });
  return { run: next, job: structuredClone(job), deduplicated: false };
}

export async function reconcileProviderJobs(run, lookupFn) {
  if (typeof lookupFn !== 'function') throw new Error('lookupFn(job) is required to reconcile provider jobs.');
  const next = structuredClone(run);
  const reconciled = [];
  for (const job of next.providerJobs) {
    if (['completed', 'cancelled', 'failed'].includes(job.status)) continue;
    const remote = await lookupFn(structuredClone(job));
    if (remote && remote.status) {
      job.status = String(remote.status);
      if (remote.externalJobId) job.externalJobId = String(remote.externalJobId);
      job.reconciledAt = nowIso();
      job.updatedAt = job.reconciledAt;
      reconciled.push({ idempotencyKey: job.idempotencyKey, externalJobId: job.externalJobId, status: job.status });
    }
  }
  if (reconciled.length) {
    next.revision += 1;
    next.updatedAt = nowIso();
    appendRunEvent(next, 'provider.jobs.reconciled', { count: reconciled.length, reconciled });
  }
  return { run: next, reconciled };
}

export function invalidateDependentStages(run, { fromStage = 'project_compilation', newProjectIrSha256 } = {}) {
  if (!newProjectIrSha256 || newProjectIrSha256 === run.projectIrSha256) return run;
  const startIdx = STAGE_INDEX.get(fromStage);
  if (startIdx === undefined) throw new Error(`Unknown stage for invalidation: ${fromStage}`);
  const next = structuredClone(run);
  const invalidated = [];
  for (let i = startIdx; i < next.stages.length; i += 1) {
    const st = next.stages[i];
    if (st.stage === 'completed' || st.status !== 'pending') {
      st.status = 'pending';
      st.outputHash = null;
      st.checkpointRef = null;
      st.error = null;
      st.updatedAt = nowIso();
      invalidated.push(st.stage);
    }
  }
  next.projectIrSha256 = newProjectIrSha256;
  next.deliveryReceipt = null;
  if (!TERMINAL_STATES.has(next.status)) {
    next.status = fromStage;
    next.currentStage = fromStage;
  }
  next.revision += 1;
  next.updatedAt = nowIso();
  appendRunEvent(next, 'stages.invalidated', { fromStage, newProjectIrSha256, invalidated });
  return next;
}

export function retryDurableStage(run, stageName) {
  const idx = STAGE_INDEX.get(stageName);
  if (idx === undefined) throw new Error(`Unknown stage: ${stageName}`);
  if (run.cancelRequested) throw new Error(`Run ${run.runId} is cancelled and cannot retry.`);
  const next = structuredClone(run);
  const stage = next.stages[idx];
  stage.status = 'running';
  stage.attempts = (stage.attempts || 0) + 1;
  stage.error = null;
  stage.updatedAt = nowIso();
  next.status = stageName;
  next.currentStage = stageName;
  next.lastError = null;
  next.revision += 1;
  next.updatedAt = stage.updatedAt;
  appendRunEvent(next, 'production.stage.retried', { stage: stageName, attempts: stage.attempts });
  return next;
}

export function requestRunCancellation(run, reason = 'Cancelled by user.') {
  const next = structuredClone(run);
  const ts = nowIso();
  next.cancelRequested = true;
  next.cancelReason = redactText(reason).slice(0, 400);
  if (!TERMINAL_STATES.has(next.status)) {
    next.status = 'cancelling';
  }
  next.revision += 1;
  next.updatedAt = ts;
  appendRunEvent(next, 'run.cancel_requested', { reason: next.cancelReason });
  return next;
}

export function acquireRunLease(run, { ownerId, ttlMs = 60_000, nowMs = Date.now() } = {}) {
  const next = structuredClone(run);
  next.lease = {
    ownerId: String(ownerId || 'runtime'),
    heartbeatAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + Math.max(5_000, ttlMs)).toISOString()
  };
  next.updatedAt = next.lease.heartbeatAt;
  return next;
}

export async function recoverStuckRuns(runsRoot, { nowMs = Date.now() } = {}) {
  const runs = await listDurableRuns(runsRoot);
  const actions = [];
  for (const run of runs) {
    if (run.corruptCheckpoint) {
      actions.push({ runId: run.runId, action: 'corrupt-checkpoint-flagged' });
      continue;
    }
    if (TERMINAL_STATES.has(run.status)) continue;
    // Pending approvals MUST stay waiting_for_approval across restarts
    if ((run.approvals || []).some(a => a.status === 'pending')) {
      if (run.status !== 'waiting_for_approval') {
        run.status = 'waiting_for_approval';
        await saveDurableRun(runsRoot, run);
      }
      actions.push({ runId: run.runId, action: 'approval-preserved' });
      continue;
    }
    // Durable cancel flags survive restarts
    if (run.cancelRequested) {
      const next = transitionDurableRun(run, 'cancelled', { error: { code: 'CANCELLED', message: run.cancelReason || 'Cancelled before restart.', retryable: false } });
      await saveDurableRun(runsRoot, next);
      actions.push({ runId: run.runId, action: 'cancelled-on-recovery' });
      continue;
    }
    const leaseExpired = !run.lease || Date.parse(run.lease.expiresAt || '') <= nowMs;
    if (ACTIVE_LEASE_STATES.has(run.status) && leaseExpired) {
      const paused = structuredClone(run);
      paused.status = 'paused';
      paused.lease = null;
      paused.revision = (paused.revision || 0) + 1;
      paused.updatedAt = new Date(nowMs).toISOString();
      appendRunEvent(paused, 'run.recovered_stale_lease', { previousStage: run.currentStage, previousStatus: run.status });
      await saveDurableRun(runsRoot, paused);
      actions.push({ runId: run.runId, action: 'stale-lease-paused', stage: run.currentStage });
    }
  }
  return actions;
}

export function replayRunEvents(run, cursor = null) {
  const events = Array.isArray(run?.events) ? run.events : [];
  if (cursor === null || cursor === undefined || cursor === '') {
    return { events: [...events], lastSeq: run?.eventSeq || 0, gapDetected: false };
  }
  let targetSeq = Number.NaN;
  if (/^\d+$/.test(String(cursor))) {
    targetSeq = Number(cursor);
  } else {
    const matched = events.find(e => e.eventId === String(cursor));
    if (matched) targetSeq = matched.seq;
    else {
      const suffix = /:(\d+)$/.exec(String(cursor));
      if (suffix) targetSeq = Number(suffix[1]);
    }
  }
  if (!Number.isFinite(targetSeq)) {
    return { events: [...events], lastSeq: run?.eventSeq || 0, gapDetected: true };
  }
  const oldestSeq = events.length ? events[0].seq : 0;
  const gapDetected = events.length > 0 && targetSeq < oldestSeq - 1;
  return {
    events: events.filter(e => e.seq > targetSeq),
    lastSeq: run?.eventSeq || 0,
    gapDetected
  };
}
