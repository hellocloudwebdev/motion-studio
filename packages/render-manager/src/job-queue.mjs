// Phase 9: Persistent local render job queue and lifecycle manager.
// Enforces Phase 1 contracts (validateRenderJob, canTransitionRenderJob),
// atomic disk persistence (tmp + rename), idempotency keys, concurrency=1
// default, heartbeat/timeout sweeps, AbortController cancellation, bounded
// structured logs, and startup crash recovery.

import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  RENDER_JOB_STATUSES,
  canTransitionRenderJob,
  validateRenderJob
} from '../../core/src/contracts.mjs';

const ACTIVE_STATES = new Set(['validating', 'preparing', 'rendering', 'encoding', 'verifying']);
const TERMINAL_STATES = new Set(['completed', 'failed', 'cancelled']);
const MAX_LOGS_PER_JOB = 500;
const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

async function atomicWriteJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function makeJobId() {
  return `rjob-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
}

export function createRenderJobQueue({
  storeFile = null,
  maxConcurrency = 1,
  staleTimeoutMs = 0,
  sweepIntervalMs = 0,
  runner = null,
  onEvent = () => {},
  onPersistError = null
} = {}) {
  const effectiveConcurrency = Math.max(1, Math.min(4, Math.floor(Number(maxConcurrency) || 1)));
  let jobs = [];
  const controllers = new Map();
  let runningCount = 0;
  let loaded = false;
  let saveChain = Promise.resolve();
  let lastPersistError = null;
  let sweepTimer = null;

  function emit(type, job, extra = null) {
    try {
      onEvent({
        type,
        jobId: job?.id ?? null,
        status: job?.status ?? null,
        progress: job?.progress ?? null,
        currentStage: job?.currentStage ?? null,
        ...(extra ? { detail: extra } : {})
      });
    } catch { /* observers never break the queue */ }
  }

  function persist() {
    if (!storeFile) return Promise.resolve();
    const snapshot = { schemaVersion: '1.0.0', updatedAt: nowIso(), jobs };
    saveChain = saveChain
      .then(() => atomicWriteJson(storeFile, snapshot))
      .then(() => {
        lastPersistError = null;
      })
      .catch(err => {
        const record = {
          code: typeof err?.code === 'string' ? err.code : 'PERSIST_FAILED',
          message: String(err?.message || err),
          at: nowIso()
        };
        lastPersistError = record;
        emit('persist_error', null, record);
        if (typeof onPersistError === 'function') {
          try { onPersistError(err, record); } catch { /* observer errors must not wedge saveChain */ }
        } else {
          console.warn(`[render-job-queue] Failed to persist ${storeFile}: ${record.code} ${record.message}`);
        }
      });
    return saveChain;
  }

  function pushLog(job, message, { level = 'info', stage = null } = {}) {
    if (!Array.isArray(job.logs)) job.logs = [];
    job.logs.push({
      ts: nowIso(),
      level: ['debug', 'info', 'warn', 'error'].includes(level) ? level : 'info',
      stage: stage || job.currentStage || job.status,
      message: String(message ?? '').slice(0, 1000)
    });
    if (job.logs.length > MAX_LOGS_PER_JOB) {
      job.logs.splice(0, job.logs.length - MAX_LOGS_PER_JOB);
    }
  }

  function transition(job, nextStatus, patch = {}) {
    if (!RENDER_JOB_STATUSES.includes(nextStatus)) {
      throw new Error(`Invalid render job status: ${String(nextStatus)}`);
    }
    if (job.status !== nextStatus && !canTransitionRenderJob(job.status, nextStatus)) {
      const err = new Error(`Illegal render job transition: ${job.status} -> ${nextStatus} for ${job.id}`);
      err.code = 'ILLEGAL_JOB_TRANSITION';
      throw err;
    }
    const ts = nowIso();
    job.status = nextStatus;
    job.updatedAt = ts;
    job.lastHeartbeatAt = ts;
    if (patch.currentStage !== undefined) job.currentStage = String(patch.currentStage);
    else job.currentStage = nextStatus;
    if (patch.progress !== undefined) {
      job.progress = Math.max(0, Math.min(100, Number(patch.progress) || 0));
    } else if (nextStatus === 'completed') {
      job.progress = 100;
    } else if (nextStatus === 'queued') {
      job.progress = 0;
    }
    if (patch.error !== undefined) job.error = patch.error;
    if (nextStatus === 'completed' || nextStatus === 'queued') job.error = null;
    if (patch.artifact !== undefined) job.artifact = patch.artifact;
    if (nextStatus === 'validating' && !job.startedAt) job.startedAt = ts;
    if (TERMINAL_STATES.has(nextStatus)) job.completedAt = ts;
    else if (nextStatus === 'queued') job.completedAt = null;
    emit('transition', job);
    return job;
  }

  async function load() {
    if (loaded) return jobs;
    if (storeFile) {
      try {
        const raw = JSON.parse(await readFile(storeFile, 'utf8'));
        if (Array.isArray(raw?.jobs)) {
          jobs = raw.jobs.filter(j => j && typeof j === 'object' && typeof j.id === 'string');
        }
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    loaded = true;
    await recoverStaleOnStartup();
    return jobs;
  }

  async function recoverStaleOnStartup() {
    let recovered = 0;
    for (const job of jobs) {
      if (ACTIVE_STATES.has(job.status)) {
        job.error = {
          code: 'CRASH_RECOVERY',
          message: `Job interrupted while in "${job.status}" before runtime restart; ready to retry.`,
          retryable: true
        };
        pushLog(job, job.error.message, { level: 'warn', stage: job.status });
        transition(job, 'failed', { error: job.error, currentStage: 'crash-recovery' });
        recovered += 1;
      }
    }
    if (recovered > 0) await persist();
    return recovered;
  }

  function cloneJob(job) {
    return job ? structuredClone(job) : null;
  }

  function findJob(id) {
    return jobs.find(j => j.id === id) || null;
  }

  async function enqueue(input = {}) {
    await load();
    const projectId = String(input.projectId || '').trim();
    if (!ID_RE.test(projectId)) {
      const err = new Error('projectId must be 1-80 characters of [a-zA-Z0-9_-].');
      err.code = 'INVALID_PROJECT_ID';
      throw err;
    }
    const idempotencyKey = String(input.idempotencyKey || `${projectId}:${input.quality || 'draft'}:${input.targetId || 'master'}:${input.projectIrSha256 || Date.now()}`).slice(0, 200);

    // Idempotency: return active, queued, or completed job with matching key
    if (input.forceNew !== true) {
      const existing = jobs.find(j =>
        j.idempotencyKey === idempotencyKey &&
        j.projectId === projectId &&
        j.status !== 'failed' &&
        j.status !== 'cancelled'
      );
      if (existing) {
        return { job: cloneJob(existing), deduplicated: true };
      }
    }

    const ts = nowIso();
    const job = {
      id: makeJobId(),
      projectId,
      idempotencyKey,
      status: 'created',
      progress: 0,
      currentStage: 'created',
      quality: ['draft', 'standard', 'high', 'delivery'].includes(input.quality) ? input.quality : 'draft',
      targetId: typeof input.targetId === 'string' && input.targetId.trim() ? input.targetId.trim().slice(0, 80) : 'master',
      engine: typeof input.engine === 'string' && input.engine.trim() ? input.engine.trim().slice(0, 40) : 'hyperframes',
      ...(typeof input.projectIrSha256 === 'string' && /^[a-f0-9]{64}$/i.test(input.projectIrSha256)
        ? { projectIrSha256: input.projectIrSha256.toLowerCase() }
        : {}),
      attempts: 0,
      attempt: 0,
      attemptHistory: [],
      createdAt: ts,
      updatedAt: ts,
      lastHeartbeatAt: ts,
      startedAt: null,
      completedAt: null,
      artifact: null,
      error: null,
      logs: []
    };

    const validation = validateRenderJob(job);
    if (!validation.valid) {
      const err = new Error('Render job failed contract validation: ' + validation.issues.map(i => i.message).join('; '));
      err.code = 'INVALID_RENDER_JOB';
      err.issues = validation.issues;
      throw err;
    }

    pushLog(job, `Created render job (${job.engine}, quality=${job.quality}, target=${job.targetId}).`, { stage: 'created' });
    jobs.push(job);
    if (input.autoQueue !== false) {
      transition(job, 'validating', { currentStage: 'validating', progress: 2 });
      transition(job, 'queued', { currentStage: 'queued', progress: 0 });
      pushLog(job, 'Validated contract and queued for local execution.', { stage: 'queued' });
    }
    await persist();
    if (input.autoStart !== false && runner) {
      void pump();
    }
    return { job: cloneJob(job), deduplicated: false };
  }

  async function transitionJob(id, nextStatus, patch = {}) {
    await load();
    const job = findJob(id);
    if (!job) {
      const err = new Error(`Render job not found: ${id}`);
      err.code = 'JOB_NOT_FOUND';
      throw err;
    }
    transition(job, nextStatus, patch);
    if (patch.log) pushLog(job, patch.log, { level: patch.logLevel || 'info', stage: job.currentStage });
    await persist();
    return cloneJob(job);
  }

  async function heartbeat(id, { progress, currentStage, log, logLevel } = {}) {
    await load();
    const job = findJob(id);
    if (!job) return null;
    if (TERMINAL_STATES.has(job.status)) return cloneJob(job);
    job.lastHeartbeatAt = nowIso();
    job.updatedAt = job.lastHeartbeatAt;
    if (progress !== undefined) job.progress = Math.max(0, Math.min(100, Number(progress) || 0));
    if (currentStage !== undefined) job.currentStage = String(currentStage);
    if (log) pushLog(job, log, { level: logLevel || 'info', stage: job.currentStage });
    emit('heartbeat', job);
    await persist();
    return cloneJob(job);
  }

  async function cancelJob(id, reason = 'Cancelled by user.') {
    await load();
    const job = findJob(id);
    if (!job) {
      const err = new Error(`Render job not found: ${id}`);
      err.code = 'JOB_NOT_FOUND';
      throw err;
    }
    if (job.status === 'completed' || job.status === 'cancelled') return cloneJob(job);
    const controller = controllers.get(id);
    if (controller) controller.abort(new Error(reason));
    transition(job, 'cancelled', {
      currentStage: 'cancelled',
      error: { code: 'CANCELLED', message: String(reason), retryable: true }
    });
    pushLog(job, String(reason), { level: 'warn', stage: 'cancelled' });
    await persist();
    return cloneJob(job);
  }

  async function retryJob(id) {
    await load();
    const job = findJob(id);
    if (!job) {
      const err = new Error(`Render job not found: ${id}`);
      err.code = 'JOB_NOT_FOUND';
      throw err;
    }
    if (job.status !== 'failed' && job.status !== 'cancelled') {
      const err = new Error(`Only failed or cancelled jobs can be retried (current: ${job.status}).`);
      err.code = 'JOB_NOT_RETRYABLE';
      throw err;
    }
    if (!Array.isArray(job.attemptHistory)) job.attemptHistory = [];
    const previousAttempt = Number.isInteger(job.attempt) && job.attempt > 0
      ? job.attempt
      : (Number.isInteger(job.attempts) ? job.attempts : 0);
    job.attemptHistory.push({
      attempt: previousAttempt,
      status: job.status,
      startedAt: job.startedAt ?? null,
      completedAt: job.completedAt ?? null,
      artifact: job.artifact ? structuredClone(job.artifact) : null,
      error: job.error ? structuredClone(job.error) : null,
      archivedAt: nowIso()
    });
    job.artifact = null;
    job.startedAt = null;
    transition(job, 'queued', { currentStage: 'queued', progress: 0, error: null, artifact: null });
    pushLog(job, `Re-queued for retry (previous attempts=${previousAttempt}).`, { stage: 'queued' });
    await persist();
    if (runner) void pump();
    return cloneJob(job);
  }

  function startStaleSweepInterval({ intervalMs = 60_000, maxIdleMs = staleTimeoutMs } = {}) {
    stopStaleSweepInterval();
    const ms = Math.max(25, Math.floor(Number(intervalMs) || 60_000));
    sweepTimer = setInterval(() => {
      void sweepStaleJobs({ maxIdleMs }).catch(() => {});
    }, ms);
    if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
    return sweepTimer;
  }

  function stopStaleSweepInterval() {
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
  }

  if (Number(sweepIntervalMs) > 0) {
    startStaleSweepInterval({ intervalMs: Number(sweepIntervalMs), maxIdleMs: staleTimeoutMs });
  }

  async function sweepStaleJobs({ maxIdleMs = staleTimeoutMs, nowMs = Date.now() } = {}) {
    await load();
    // 0 / negative disables automatic timeout kills (agent watchdog inspects health instead).
    if (!(Number(maxIdleMs) > 0)) return [];
    const stale = [];
    for (const job of jobs) {
      if (!ACTIVE_STATES.has(job.status)) continue;
      const last = Date.parse(job.lastHeartbeatAt || job.updatedAt || job.createdAt || '');
      if (Number.isFinite(last) && nowMs - last > maxIdleMs) {
        const controller = controllers.get(job.id);
        if (controller) controller.abort(new Error('Heartbeat timeout exceeded.'));
        const error = {
          code: 'HEARTBEAT_TIMEOUT',
          message: `Job exceeded stale heartbeat threshold (${Math.round(maxIdleMs / 1000)}s) in stage "${job.currentStage}".`,
          retryable: true
        };
        transition(job, 'failed', { currentStage: 'timeout', error });
        pushLog(job, error.message, { level: 'error', stage: 'timeout' });
        stale.push(cloneJob(job));
      }
    }
    if (stale.length) await persist();
    return stale;
  }

  async function runSingleJob(job) {
    const controller = new AbortController();
    controllers.set(job.id, controller);
    job.attempts = (job.attempts || 0) + 1;
    job.attempt = job.attempts;
    if (!Array.isArray(job.attemptHistory)) job.attemptHistory = [];
    try {
      transition(job, 'preparing', { currentStage: 'preparing', progress: 10 });
      pushLog(job, `Starting attempt ${job.attempts} (${job.engine}).`, { stage: 'preparing' });
      await persist();

      const ctx = {
        job: cloneJob(job),
        signal: controller.signal,
        update: async (nextStatus, patch = {}) => {
          if (job.status === 'cancelled') return;
          if (nextStatus && nextStatus !== job.status) transition(job, nextStatus, patch);
          else {
            job.lastHeartbeatAt = nowIso();
            job.updatedAt = job.lastHeartbeatAt;
            if (patch.progress !== undefined) job.progress = Math.max(0, Math.min(100, Number(patch.progress) || 0));
            if (patch.currentStage !== undefined) job.currentStage = String(patch.currentStage);
          }
          if (patch.log) pushLog(job, patch.log, { level: patch.logLevel || 'info', stage: job.currentStage });
          await persist();
        },
        heartbeat: patch => heartbeat(job.id, patch)
      };

      const artifact = await runner(ctx);
      if (job.status === 'cancelled' || controller.signal.aborted) {
        if (job.status !== 'cancelled') {
          transition(job, 'cancelled', { currentStage: 'cancelled', error: { code: 'CANCELLED', message: 'Aborted.', retryable: true } });
          await persist();
        }
        return;
      }
      if (job.status !== 'verifying') {
        if (job.status === 'preparing') transition(job, 'rendering', { progress: 60 });
        if (job.status === 'rendering') transition(job, 'encoding', { progress: 82 });
        if (job.status === 'encoding') transition(job, 'verifying', { progress: 92 });
      }
      transition(job, 'completed', { progress: 100, currentStage: 'completed', artifact: artifact ?? null });
      pushLog(job, 'Render verified and completed.', { stage: 'completed' });
      await persist();
    } catch (err) {
      if (job.status === 'cancelled' || controller.signal.aborted || err?.name === 'AbortError') {
        if (job.status !== 'cancelled') {
          transition(job, 'cancelled', { currentStage: 'cancelled', error: { code: 'CANCELLED', message: err?.message || 'Cancelled.', retryable: true } });
          pushLog(job, err?.message || 'Cancelled.', { level: 'warn', stage: 'cancelled' });
          await persist();
        }
      } else {
        const error = {
          code: typeof err?.code === 'string' ? err.code : 'RENDER_FAILED',
          message: String(err?.message || err).slice(0, 800),
          retryable: err?.retryable !== false
        };
        if (job.status !== 'failed') {
          transition(job, 'failed', { currentStage: 'failed', error });
        }
        pushLog(job, error.message, { level: 'error', stage: 'failed' });
        await persist();
      }
    } finally {
      controllers.delete(job.id);
      runningCount = Math.max(0, runningCount - 1);
      if (runner) void pump();
    }
  }

  async function pump() {
    await load();
    if (!runner) return;
    while (runningCount < effectiveConcurrency) {
      const next = jobs.find(j => j.status === 'queued');
      if (!next) break;
      runningCount += 1;
      void runSingleJob(next);
    }
  }

  async function stats() {
    await load();
    const byStatus = Object.fromEntries(RENDER_JOB_STATUSES.map(status => [status, 0]));
    for (const job of jobs) {
      byStatus[job.status] = (byStatus[job.status] || 0) + 1;
    }
    const active = jobs.filter(j => ACTIVE_STATES.has(j.status)).length;
    return {
      total: jobs.length,
      queued: byStatus.queued || 0,
      active,
      completed: byStatus.completed || 0,
      failed: byStatus.failed || 0,
      cancelled: byStatus.cancelled || 0,
      byStatus,
      runningCount,
      maxConcurrency: effectiveConcurrency,
      lastPersistError: lastPersistError ? { ...lastPersistError } : null
    };
  }

  async function position(id) {
    await load();
    const queued = jobs.filter(j => j.status === 'queued');
    const idx = queued.findIndex(j => j.id === id);
    return idx >= 0 ? idx + 1 : null;
  }

  return {
    maxConcurrency: effectiveConcurrency,
    load,
    recoverStaleOnStartup,
    enqueue,
    get: async id => { await load(); return cloneJob(findJob(id)); },
    list: async ({ projectId = null, status = null } = {}) => {
      await load();
      return jobs
        .filter(j => (!projectId || j.projectId === projectId) && (!status || j.status === status))
        .slice()
        .reverse()
        .map(cloneJob);
    },
    stats,
    position,
    getLastPersistError: () => (lastPersistError ? { ...lastPersistError } : null),
    transitionJob,
    heartbeat,
    cancelJob,
    retryJob,
    sweepStaleJobs,
    startStaleSweepInterval,
    stopStaleSweepInterval,
    pump,
    waitForIdle: async () => {
      while (runningCount > 0) await new Promise(r => setTimeout(r, 15));
      await saveChain;
    },
    flush: () => saveChain
  };
}
