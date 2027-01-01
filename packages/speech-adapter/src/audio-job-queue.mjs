// Background audio/TTS job queue reusing Motion Studio's render-job lifecycle pattern:
// atomic 0600 disk persistence, idempotency dedupe, AbortController cancellation,
// crash recovery on restart, and selective segment regeneration support.

import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ACTIVE = new Set(['preparing', 'generating', 'mastering', 'verifying']);

async function atomicWriteJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(5).toString('hex')}`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function createAudioJobQueue({ storeFile = null, maxConcurrency = 1, runner } = {}) {
  if (typeof runner !== 'function') throw new Error('createAudioJobQueue requires a runner(job, { signal, update }) function.');
  const limit = Math.max(1, Math.min(2, Math.floor(Number(maxConcurrency) || 1)));
  let jobs = [];
  let loaded = false;
  let running = 0;
  let saveChain = Promise.resolve();
  const controllers = new Map();

  async function load() {
    if (loaded) return;
    loaded = true;
    if (!storeFile) return;
    try {
      const data = JSON.parse(await readFile(storeFile, 'utf8'));
      if (Array.isArray(data?.jobs)) {
        jobs = data.jobs.map(j => ACTIVE.has(j.status) ? { ...j, status: 'failed', error: 'Recovered after runtime restart.', updatedAt: new Date().toISOString() } : j);
      }
    } catch {}
  }

  function persist() {
    if (!storeFile) return Promise.resolve();
    const snap = { schemaVersion: '1.0.0', updatedAt: new Date().toISOString(), jobs };
    saveChain = saveChain.then(() => atomicWriteJson(storeFile, snap)).catch(() => {});
    return saveChain;
  }

  function pump() {
    while (running < limit) {
      const next = jobs.find(j => j.status === 'queued');
      if (!next) break;
      running += 1;
      next.status = 'preparing';
      next.updatedAt = new Date().toISOString();
      const ac = new AbortController();
      controllers.set(next.id, ac);
      persist();

      Promise.resolve().then(() => runner(next, {
        signal: ac.signal,
        update: patch => {
          if (patch.status) next.status = patch.status;
          if (Number.isFinite(patch.progress)) next.progress = Math.max(0, Math.min(1, patch.progress));
          if (patch.stage) next.stage = String(patch.stage);
          next.updatedAt = new Date().toISOString();
          return persist();
        }
      })).then(result => {
        if (ac.signal.aborted) {
          next.status = 'cancelled';
        } else {
          next.status = 'completed';
          next.progress = 1;
          next.result = result ?? null;
        }
      }).catch(err => {
        if (ac.signal.aborted || err?.name === 'AbortError') next.status = 'cancelled';
        else { next.status = 'failed'; next.error = err?.message || String(err); }
      }).finally(() => {
        next.updatedAt = new Date().toISOString();
        controllers.delete(next.id);
        running -= 1;
        persist();
        pump();
      });
    }
  }

  return {
    async enqueue({ projectId, segmentIds = null, idempotencyKey = null, payload = {} }) {
      await load();
      if (idempotencyKey) {
        const existing = jobs.find(j => j.idempotencyKey === idempotencyKey && (j.status === 'completed' || j.status === 'queued' || ACTIVE.has(j.status)));
        if (existing) return { job: { ...existing }, deduped: true };
      }
      const now = new Date().toISOString();
      const job = {
        id: `ajob-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`,
        kind: 'audio-tts',
        projectId: String(projectId || ''),
        segmentIds: Array.isArray(segmentIds) ? [...segmentIds] : null,
        idempotencyKey,
        payload,
        status: 'queued',
        progress: 0,
        stage: 'queued',
        result: null,
        error: null,
        createdAt: now,
        updatedAt: now
      };
      jobs.push(job);
      if (jobs.length > 500) jobs = jobs.slice(-500);
      await persist();
      pump();
      return { job: { ...job }, deduped: false };
    },
    async get(jobId) {
      await load();
      const j = jobs.find(x => x.id === jobId);
      return j ? { ...j } : null;
    },
    async list({ projectId = null } = {}) {
      await load();
      return (projectId ? jobs.filter(j => j.projectId === projectId) : jobs).map(j => ({ ...j }));
    },
    async cancel(jobId) {
      await load();
      const j = jobs.find(x => x.id === jobId);
      if (!j) return false;
      if (j.status === 'queued') { j.status = 'cancelled'; j.updatedAt = new Date().toISOString(); await persist(); return true; }
      const ac = controllers.get(jobId);
      if (ac) { ac.abort(); return true; }
      return false;
    }
  };
}
