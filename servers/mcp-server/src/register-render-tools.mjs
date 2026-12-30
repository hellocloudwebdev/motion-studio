// Phase 2 Task 2.1: 7 async render.* MCP tools alongside the preserved 56 video.* tools.
// Single Queue Owner (ADR-003): uses the in-process RenderJobQueue when hosted by
// apps/local-runtime, or forwards to MOTION_STUDIO_RUNTIME_URL in stdio mode
// (returning RUNTIME_REQUIRED when offline). Never creates a second queue.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { projectIrSha256, validateProject } from '../../../packages/core/src/index.mjs';
import { resolveRegistryRouting } from '../../../packages/render-manager/src/engine-runners.mjs';
import { createRuntimeQueueClient } from './runtime-queue-client.mjs';

const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const DEFAULT_ENGINES = Object.freeze(['hyperframes', 'threejs', 'blender', 'effectcraft', 'mixed']);

function jsonResponse(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {})
  };
}

function errorResponse(err) {
  return jsonResponse({
    ok: false,
    code: err?.code || 'RENDER_TOOL_ERROR',
    error: err?.message || String(err),
    ...(err?.details ? { details: err.details } : {}),
    ...(err?.runtimeUrl !== undefined ? { runtimeUrl: err.runtimeUrl } : {})
  }, true);
}

function assertSafeProjectId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    const err = new Error('projectId must match [a-zA-Z0-9_-]{1,80}.');
    err.code = 'INVALID_PROJECT_ID';
    throw err;
  }
  return id;
}

function isContainedInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function registerRenderTools(server, {
  projectsRoot,
  renderJobQueue = null,
  renderSupportedEngines = null,
  runtimeUrl = process.env.MOTION_STUDIO_RUNTIME_URL || null,
  runtimeToken = process.env.MOTION_STUDIO_MCP_TOKEN || process.env.MOTION_STUDIO_TOKEN || null,
  fetchImpl = globalThis.fetch
} = {}) {
  const supportedEngines = Array.isArray(renderSupportedEngines) && renderSupportedEngines.length
    ? renderSupportedEngines
    : DEFAULT_ENGINES;
  const remoteClient = renderJobQueue ? null : createRuntimeQueueClient({ runtimeUrl, token: runtimeToken, fetchImpl });

  async function loadStoredProject(projectId) {
    assertSafeProjectId(projectId);
    const projectFile = path.join(projectsRoot, projectId, 'project.json');
    return JSON.parse(await readFile(projectFile, 'utf8'));
  }

  async function getJob(jobId, extra) {
    if (renderJobQueue) {
      const job = await renderJobQueue.get(jobId);
      if (!job) {
        const err = new Error(`Render job not found: ${jobId}`);
        err.code = 'JOB_NOT_FOUND';
        throw err;
      }
      return job;
    }
    const job = await remoteClient.getJob(jobId, { signal: extra?.signal });
    if (!job) {
      const err = new Error(`Render job not found: ${jobId}`);
      err.code = 'JOB_NOT_FOUND';
      throw err;
    }
    return job;
  }

  // 1. render.validate (read)
  server.tool('render.validate', 'Validate a Canonical Video IR project (by inline object or projectId) and check registry-backed engine routing without queueing a render.', {
    project: z.record(z.string(), z.unknown()).optional(),
    projectId: z.string().regex(ID_RE).optional(),
    availableEngines: z.array(z.string()).optional()
  }, async ({ project, projectId, availableEngines }) => {
    try {
      const doc = project || (projectId ? await loadStoredProject(projectId) : null);
      if (!doc) {
        return jsonResponse({ ok: false, code: 'PROJECT_REQUIRED', error: 'Provide either project or projectId.' }, true);
      }
      const validation = validateProject(doc);
      const routing = validation.valid ? resolveRegistryRouting(doc, { availableEngines }) : null;
      return jsonResponse({
        ok: validation.valid,
        projectIrSha256: projectIrSha256(doc),
        supportedEngines,
        validation,
        routing
      }, !validation.valid);
    } catch (err) {
      return errorResponse(err);
    }
  });

  // 2. render.create_job (render)
  server.tool('render.create_job', 'Create a persistent render job in the single Motion Studio runtime queue with optional idempotencyKey.', {
    projectId: z.string().regex(ID_RE),
    quality: z.enum(['draft', 'standard', 'high', 'delivery']).default('draft'),
    targetId: z.string().min(1).max(80).default('master'),
    engine: z.string().min(1).max(40).default('hyperframes'),
    idempotencyKey: z.string().min(1).max(200).optional(),
    autoStart: z.boolean().default(false)
  }, async ({ projectId, quality, targetId, engine, idempotencyKey, autoStart }, extra) => {
    try {
      if (renderJobQueue) {
        const doc = await loadStoredProject(projectId);
        const validation = validateProject(doc);
        if (!validation.valid) {
          return jsonResponse({ ok: false, code: 'INVALID_VIDEO_IR', validation }, true);
        }
        const enqueued = await renderJobQueue.enqueue({
          projectId,
          quality,
          targetId,
          engine,
          idempotencyKey,
          projectIrSha256: projectIrSha256(doc),
          autoStart
        });
        const position = await renderJobQueue.position?.(enqueued.job.id) ?? null;
        return jsonResponse({ ok: true, ...enqueued, position, supportedEngines });
      }
      const result = await remoteClient.createJob(
        { projectId, quality, targetId, engine, idempotencyKey, autoStart },
        { signal: extra?.signal }
      );
      return jsonResponse({ ok: true, ...result, supportedEngines });
    } catch (err) {
      return errorResponse(err);
    }
  });

  // 3. render.start (render)
  server.tool('render.start', 'Start a queued render job on the single Motion Studio runtime queue.', {
    jobId: z.string().regex(ID_RE)
  }, async ({ jobId }, extra) => {
    try {
      if (renderJobQueue) {
        const job = await getJob(jobId);
        if (job.status === 'failed' || job.status === 'cancelled') {
          const retried = await renderJobQueue.retryJob(jobId);
          return jsonResponse({ ok: true, started: true, retried: true, job: retried });
        }
        if (job.status === 'queued') {
          void renderJobQueue.pump();
          return jsonResponse({ ok: true, started: true, job: await renderJobQueue.get(jobId) });
        }
        return jsonResponse({ ok: true, started: false, reason: `Job is already in status "${job.status}".`, job });
      }
      const data = await remoteClient.startJob(jobId, { signal: extra?.signal });
      return jsonResponse({ ok: true, ...data });
    } catch (err) {
      return errorResponse(err);
    }
  });

  // 4. render.get_status (read)
  server.tool('render.get_status', 'Inspect live status, queue position, progress, attempt metadata, and recent logs for one render job.', {
    jobId: z.string().regex(ID_RE)
  }, async ({ jobId }, extra) => {
    try {
      const job = await getJob(jobId, extra);
      const position = renderJobQueue ? (await renderJobQueue.position?.(jobId) ?? null) : null;
      return jsonResponse({
        ok: true,
        jobId: job.id,
        projectId: job.projectId,
        status: job.status,
        progress: job.progress,
        currentStage: job.currentStage,
        engine: job.engine,
        quality: job.quality,
        attempt: job.attempt ?? job.attempts ?? 0,
        attempts: job.attempts ?? 0,
        attemptHistory: job.attemptHistory ?? [],
        position,
        artifact: job.artifact ?? null,
        error: job.error ?? null,
        logs: Array.isArray(job.logs) ? job.logs.slice(-25) : [],
        updatedAt: job.updatedAt ?? null
      });
    } catch (err) {
      return errorResponse(err);
    }
  });

  // 5. render.cancel (render)
  server.tool('render.cancel', 'Cancel a queued or active render job, propagating AbortSignal cancellation to the runner.', {
    jobId: z.string().regex(ID_RE),
    reason: z.string().min(1).max(300).default('Cancelled via MCP render.cancel.')
  }, async ({ jobId, reason }, extra) => {
    try {
      if (renderJobQueue) {
        const job = await renderJobQueue.cancelJob(jobId, reason);
        return jsonResponse({ ok: true, cancelled: job.status === 'cancelled', job });
      }
      const job = await remoteClient.cancelJob(jobId, reason, { signal: extra?.signal });
      return jsonResponse({ ok: true, cancelled: job?.status === 'cancelled', job });
    } catch (err) {
      return errorResponse(err);
    }
  });

  // 6. render.get_artifacts (read)
  server.tool('render.get_artifacts', 'Return artifact paths, SHA-256 checksum, verification status, and evidence paths for a render job.', {
    jobId: z.string().regex(ID_RE)
  }, async ({ jobId }, extra) => {
    try {
      const job = await getJob(jobId, extra);
      return jsonResponse({
        ok: true,
        jobId: job.id,
        projectId: job.projectId,
        status: job.status,
        verified: job.artifact?.verified === true,
        verificationStatus: job.artifact?.verificationStatus || (job.artifact?.verified === true ? 'verified' : 'unverified'),
        artifact: job.artifact ?? null
      });
    } catch (err) {
      return errorResponse(err);
    }
  });

  // 7. render.get_qa_report (read)
  server.tool('render.get_qa_report', 'Read attempt-scoped qa-report.json and repair-plan.json produced for a render job.', {
    jobId: z.string().regex(ID_RE)
  }, async ({ jobId }, extra) => {
    try {
      const job = await getJob(jobId, extra);
      const projectDir = path.join(projectsRoot, assertSafeProjectId(job.projectId));
      const attempt = Number.isInteger(job.attempt) && job.attempt > 0 ? job.attempt : (Number.isInteger(job.attempts) && job.attempts > 0 ? job.attempts : 1);
      const defaultDir = path.join(projectDir, 'renders', 'jobs', job.id, `attempt-${attempt}`);
      const qaReportPath = job.artifact?.qaReportPath || path.join(defaultDir, 'qa-report.json');
      const repairPlanPath = job.artifact?.repairPlanPath || path.join(defaultDir, 'repair-plan.json');

      if (!isContainedInside(projectsRoot, qaReportPath) || !isContainedInside(projectsRoot, repairPlanPath)) {
        const err = new Error('QA evidence path escapes the configured projects directory.');
        err.code = 'PATH_ESCAPE_BLOCKED';
        throw err;
      }

      const qaReport = await readFile(qaReportPath, 'utf8').then(t => JSON.parse(t)).catch(() => null);
      const repairPlan = await readFile(repairPlanPath, 'utf8').then(t => JSON.parse(t)).catch(() => null);
      return jsonResponse({
        ok: Boolean(qaReport || repairPlan),
        jobId: job.id,
        projectId: job.projectId,
        attempt,
        qaReportPath: qaReport ? qaReportPath : null,
        repairPlanPath: repairPlan ? repairPlanPath : null,
        qaReport,
        repairPlan
      }, !(qaReport || repairPlan));
    } catch (err) {
      return errorResponse(err);
    }
  });
}
