// Phase 6 & 5 runtime routes: durable ProductionRun lifecycle, recovery,
// event replay, and honest media capability matrix inspection.
// Feature flag: MOTION_STUDIO_ENABLE_DURABLE_RUNS=0 disables mutation/list
// routes cleanly without deleting persisted run files.

import path from 'node:path';
import {
  createDurableProductionRun,
  listDurableRuns,
  loadDurableRun,
  recoverStuckRuns,
  replayRunEvents,
  requestRunCancellation,
  resolveDurableApproval,
  retryDurableStage,
  saveDurableRun,
  transitionDurableRun
} from '../../../packages/orchestrator/src/production-run.mjs';
import { createBuiltinMediaRegistry } from '../../../packages/asset-providers/src/capability-registry.mjs';

const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

export function createProductionRunRoutes({
  configDir,
  projectsRoot,
  send,
  readJson,
  env = process.env
}) {
  const runsRoot = configDir ? path.join(configDir, 'production-runs') : path.join(projectsRoot, '.production-runs');
  const mediaRegistry = createBuiltinMediaRegistry();
  const isEnabled = () => env.MOTION_STUDIO_ENABLE_DURABLE_RUNS !== '0' && env.MOTION_STUDIO_ENABLE_DURABLE_RUNS !== 'false';

  return {
    runsRoot,
    mediaRegistry,
    reconcileOnStartup: async () => isEnabled() ? recoverStuckRuns(runsRoot).catch(() => []) : [],
    async handle(req, res, pathname, url) {
      if (req.method === 'GET' && pathname === '/api/media-capabilities') {
        const adapters = await Promise.all(mediaRegistry.listAdapters().map(async caps => {
          const adapter = mediaRegistry.getAdapter(caps.id);
          const health = await adapter.healthCheck({ env });
          return { ...caps, health };
        }));
        return send(res, 200, {
          adapters,
          matrix: mediaRegistry.getMatrix()
        }), true;
      }

      if (!pathname.startsWith('/api/production-runs')) return false;
      if (!isEnabled()) {
        return send(res, 503, {
          error: 'Durable ProductionRun routes are disabled by MOTION_STUDIO_ENABLE_DURABLE_RUNS=0.',
          featureFlag: 'MOTION_STUDIO_ENABLE_DURABLE_RUNS'
        }), true;
      }

      if (req.method === 'GET' && pathname === '/api/production-runs') {
        const projectId = url.searchParams.get('projectId') || null;
        const status = url.searchParams.get('status') || null;
        const runs = await listDurableRuns(runsRoot, { projectId, status });
        return send(res, 200, { runs, runsRoot: path.basename(runsRoot) }), true;
      }

      if (req.method === 'POST' && pathname === '/api/production-runs') {
        const body = await readJson(req).catch(() => ({}));
        const projectId = body.projectId ? String(body.projectId).trim() : null;
        if (projectId && !ID_RE.test(projectId)) return send(res, 400, { error: 'Invalid projectId.' }), true;
        const run = createDurableProductionRun({
          ...(body.runId && ID_RE.test(String(body.runId)) ? { runId: String(body.runId) } : {}),
          sessionId: typeof body.sessionId === 'string' ? body.sessionId.slice(0, 80) : null,
          projectId,
          brief: typeof body.brief === 'string' ? body.brief : '',
          intent: body.intent && typeof body.intent === 'object' ? body.intent : null,
          maxRepairCycles: Number.isInteger(body.maxRepairCycles) ? Math.max(0, Math.min(3, body.maxRepairCycles)) : 2
        });
        await saveDurableRun(runsRoot, run);
        return send(res, 201, { run }), true;
      }

      if (req.method === 'POST' && pathname === '/api/production-runs/reconcile') {
        const actions = await recoverStuckRuns(runsRoot);
        return send(res, 200, { reconciled: actions.length, actions }), true;
      }

      const match = /^\/api\/production-runs\/([a-zA-Z0-9_-]{1,80})(?:\/(events|cancel|pause|resume|retry|reconcile|approve))?$/.exec(pathname);
      if (!match) return false;
      const [, runId, action] = match;
      const run = await loadDurableRun(runsRoot, runId);
      if (!run) return send(res, 404, { error: 'ProductionRun not found.' }), true;

      if (!action && req.method === 'GET') {
        const cursor = req.headers['last-event-id'] || url.searchParams.get('since') || null;
        const replayed = replayRunEvents(run, cursor);
        return send(res, 200, { run, ...replayed }), true;
      }

      if (action === 'events' && req.method === 'GET') {
        const cursor = req.headers['last-event-id'] || url.searchParams.get('since') || null;
        return send(res, 200, { runId, ...replayRunEvents(run, cursor) }), true;
      }

      if (action === 'cancel' && req.method === 'POST') {
        const body = await readJson(req).catch(() => ({}));
        const next = requestRunCancellation(run, body.reason || 'Cancelled from Studio UI.');
        await saveDurableRun(runsRoot, next);
        return send(res, 200, { run: next }), true;
      }

      if (action === 'pause' && req.method === 'POST') {
        const next = transitionDurableRun(run, 'paused');
        await saveDurableRun(runsRoot, next);
        return send(res, 200, { run: next }), true;
      }

      if (action === 'resume' && req.method === 'POST') {
        const target = run.previousStage && run.previousStage !== 'completed' ? run.previousStage : (run.currentStage || 'briefing');
        const next = transitionDurableRun(run, target === 'queued' ? 'briefing' : target);
        await saveDurableRun(runsRoot, next);
        return send(res, 200, { run: next }), true;
      }

      if (action === 'retry' && req.method === 'POST') {
        const body = await readJson(req).catch(() => ({}));
        const stage = typeof body.stage === 'string' && body.stage.trim() ? body.stage.trim() : run.currentStage;
        const next = retryDurableStage(run, stage);
        await saveDurableRun(runsRoot, next);
        return send(res, 200, { run: next }), true;
      }

      if (action === 'reconcile' && req.method === 'POST') {
        const actions = await recoverStuckRuns(runsRoot);
        const refreshed = await loadDurableRun(runsRoot, runId);
        return send(res, 200, { run: refreshed, actions: actions.filter(a => a.runId === runId) }), true;
      }

      if (action === 'approve' && req.method === 'POST') {
        const body = await readJson(req).catch(() => ({}));
        const next = resolveDurableApproval(run, {
          id: String(body.approvalId || body.id || ''),
          decision: String(body.decision || ''),
          digest: String(body.digest || ''),
          actor: 'user'
        });
        await saveDurableRun(runsRoot, next);
        return send(res, 200, { run: next }), true;
      }

      return false;
    }
  };
}
