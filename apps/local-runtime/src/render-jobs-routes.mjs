// Phase 9 modular runtime routes for persistent Render Job Queue & Asset Cache.
// Phase 1 hardening: dispatches via registry-backed engineRunners map and
// enforces strict receipt.verified === true.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { projectIrSha256, validateProject } from '../../../packages/core/src/index.mjs';
import { createRenderAssetCache } from '../../../packages/render-manager/src/asset-cache.mjs';
import { createRenderJobQueue } from '../../../packages/render-manager/src/job-queue.mjs';
import {
  SUPPORTED_RENDER_ENGINES,
  createEngineRunners,
  dispatchEngineRender
} from '../../../packages/render-manager/src/engine-runners.mjs';

const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

export function createRenderJobsRoutes({
  projectsRoot,
  configDir,
  send,
  readJson,
  maxConcurrency = 1,
  customRunner = null,
  engineRunnerDeps = {},
  sweepIntervalMs = 0
}) {
  const storeRoot = configDir ? path.join(configDir, 'render-manager') : path.join(projectsRoot, '.render-manager');
  const cache = createRenderAssetCache({
    cacheDir: path.join(storeRoot, 'asset-cache'),
    maxBytes: 2 * 1024 * 1024 * 1024
  });
  const engineRunners = createEngineRunners(engineRunnerDeps);

  async function loadProject(projectId) {
    if (!ID_RE.test(String(projectId || ''))) {
      const err = new Error('Invalid projectId.');
      err.code = 'INVALID_PROJECT_ID';
      throw err;
    }
    const projectDir = path.join(projectsRoot, projectId);
    const projectFile = path.join(projectDir, 'project.json');
    const project = JSON.parse(await readFile(projectFile, 'utf8'));
    return { project, projectDir, projectFile };
  }

  const defaultRunner = async ctx => {
    const { job, signal, update } = ctx;
    const { project, projectDir } = await loadProject(job.projectId);
    const validation = validateProject(project);
    if (!validation.valid) {
      const err = new Error('Canonical Video IR invalid: ' + validation.issues.map(i => i.message).join('; '));
      err.code = 'INVALID_VIDEO_IR';
      err.retryable = false;
      throw err;
    }
    await update('rendering', { progress: 25, currentStage: 'rendering', log: `Dispatching render to engine "${job.engine}".` });
    const receipt = await dispatchEngineRender(
      job.engine,
      { ...ctx, project, projectDir, signal },
      engineRunners
    );
    await update('verifying', { progress: 92, currentStage: 'verifying', log: 'Verifying render artifact receipt.' });
    const verified = receipt?.verified === true;
    return {
      path: receipt?.outputPath || receipt?.output || receipt?.artifact?.path || null,
      sha256: receipt?.artifact?.sha256 || null,
      verified,
      verificationStatus: verified ? 'verified' : 'unverified',
      ...(receipt?.qaReportPath ? { qaReportPath: receipt.qaReportPath } : {}),
      ...(receipt?.repairPlanPath ? { repairPlanPath: receipt.repairPlanPath } : {}),
      ...(receipt?.evidenceDir ? { evidenceDir: receipt.evidenceDir } : {})
    };
  };

  const queue = createRenderJobQueue({
    storeFile: path.join(storeRoot, 'jobs.json'),
    maxConcurrency,
    sweepIntervalMs,
    runner: customRunner || defaultRunner
  });

  return {
    queue,
    cache,
    supportedEngines: SUPPORTED_RENDER_ENGINES,
    async handle(req, res, pathname, url) {
      if (!pathname.startsWith('/api/render-jobs') && !pathname.startsWith('/api/render-cache')) {
        return false;
      }

      if (req.method === 'GET' && pathname === '/api/render-cache/stats') {
        return send(res, 200, await cache.stats()), true;
      }
      if (req.method === 'POST' && pathname === '/api/render-cache/prune') {
        const body = await readJson(req).catch(() => ({}));
        const result = await cache.prune(body.targetBytes !== undefined ? { targetBytes: Number(body.targetBytes) } : undefined);
        return send(res, 200, { ...result, stats: await cache.stats() }), true;
      }

      if (req.method === 'GET' && pathname === '/api/render-jobs') {
        const projectId = url.searchParams.get('projectId') || null;
        const status = url.searchParams.get('status') || null;
        const jobs = await queue.list({ projectId, status });
        return send(res, 200, { jobs, maxConcurrency: queue.maxConcurrency, cache: await cache.stats() }), true;
      }
      if (req.method === 'POST' && pathname === '/api/render-jobs') {
        const body = await readJson(req).catch(() => ({}));
        const projectId = String(body.projectId || '').trim();
        let irHash = null;
        if (body.validate !== false && ID_RE.test(projectId)) {
          const { project } = await loadProject(projectId);
          const check = validateProject(project);
          if (!check.valid) {
            return send(res, 422, { error: 'Canonical Video IR validation failed.', issues: check.issues }), true;
          }
          irHash = projectIrSha256(project);
        }
        const enqueued = await queue.enqueue({
          projectId,
          quality: body.quality || 'draft',
          targetId: body.targetId || 'master',
          engine: body.engine || 'hyperframes',
          idempotencyKey: body.idempotencyKey,
          projectIrSha256: body.projectIrSha256 || irHash,
          autoStart: body.autoStart !== false
        });
        return send(res, enqueued.deduplicated ? 200 : 201, enqueued), true;
      }
      if (req.method === 'POST' && pathname === '/api/render-jobs/sweep') {
        const body = await readJson(req).catch(() => ({}));
        const stale = await queue.sweepStaleJobs(body.maxIdleMs ? { maxIdleMs: Number(body.maxIdleMs) } : undefined);
        return send(res, 200, { stale }), true;
      }

      const jobMatch = /^\/api\/render-jobs\/([a-zA-Z0-9_-]{1,80})(?:\/(start|cancel|retry))?$/.exec(pathname);
      if (jobMatch) {
        const [, jobId, action] = jobMatch;
        if (!action && req.method === 'GET') {
          const job = await queue.get(jobId);
          if (!job) return send(res, 404, { error: 'Render job not found.' }), true;
          return send(res, 200, { job, position: await queue.position?.(jobId) ?? null }), true;
        }
        if (action === 'start' && req.method === 'POST') {
          const job = await queue.get(jobId);
          if (!job) return send(res, 404, { error: 'Render job not found.' }), true;
          if (job.status === 'failed' || job.status === 'cancelled') {
            const retried = await queue.retryJob(jobId);
            return send(res, 200, { started: true, retried: true, job: retried }), true;
          }
          if (job.status === 'queued') {
            void queue.pump();
            return send(res, 200, { started: true, job: await queue.get(jobId) }), true;
          }
          return send(res, 200, { started: false, reason: `Job is already in status "${job.status}".`, job }), true;
        }
        if (action === 'cancel' && req.method === 'POST') {
          const body = await readJson(req).catch(() => ({}));
          const job = await queue.cancelJob(jobId, body.reason || 'Cancelled from Studio UI.');
          return send(res, 200, { job }), true;
        }
        if (action === 'retry' && req.method === 'POST') {
          const job = await queue.retryJob(jobId);
          return send(res, 200, { job }), true;
        }
      }

      return false;
    }
  };
}
