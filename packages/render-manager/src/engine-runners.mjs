// Unified registry-backed engine runner dispatch (Phase 1 Task 1.3, TD-ARCH-03).
// Replaces the hardcoded hyperframes-only guard in apps/local-runtime/src/render-jobs-routes.mjs.

import path from 'node:path';
import { createAdapterRegistry } from '../../adapter-registry/src/index.mjs';
import { routeScenes } from '../../core/src/index.mjs';
import { renderHyperFramesProject, resolveAttemptEvidenceDir } from './index.mjs';
import { renderMixedProject } from './mixed-render.mjs';
import { checkDiskHeadroom } from './preflight.mjs';
import { createTelemetryLogger } from './telemetry-log.mjs';
import { renderBlenderScene } from '../../blender-adapter/src/index.mjs';
import { renderThreeJsScene } from '../../threejs-adapter/src/index.mjs';
import { renderEffectCraftScene } from '../../effectcraft-adapter/src/index.mjs';
import { audioInputsFromProject } from '../../delivery-manager/src/audio-inputs.mjs';

export const SUPPORTED_RENDER_ENGINES = Object.freeze([
  'hyperframes',
  'threejs',
  'blender',
  'effectcraft',
  'mixed'
]);

export const UNIMPLEMENTED_ENGINES = new Set(['pixijs', 'remotion']);

function createEngineError(code, message, engine) {
  const err = new Error(message);
  err.code = code;
  err.engine = engine;
  err.retryable = false;
  return err;
}

function selectTargetScene(project, engine, sceneId = null) {
  const scenes = Array.isArray(project?.scenes) ? project.scenes : [];
  if (sceneId) {
    const found = scenes.find(scene => scene?.id === sceneId);
    if (!found) {
      throw createEngineError('SCENE_NOT_FOUND', `Unknown scene id "${sceneId}" for engine "${engine}".`, engine);
    }
    return found;
  }
  const matching = scenes.find(scene =>
    Array.isArray(scene?.layers) && scene.layers.some(layer => layer?.engineHint === engine)
  );
  if (matching) return matching;
  if (scenes.length > 0) return scenes[0];
  throw createEngineError('SCENE_NOT_FOUND', `Project has no renderable scenes for engine "${engine}".`, engine);
}

export function resolveRegistryRouting(project, { registry = null, scopeOpts = {}, ...routeOptions } = {}) {
  const activeRegistry = registry || createAdapterRegistry();
  const capabilities = activeRegistry.resolveEngineCapabilities(scopeOpts);
  const availableEngines = routeOptions.availableEngines || activeRegistry.resolveAvailableEngines(scopeOpts);
  return routeScenes(project, {
    ...routeOptions,
    availableEngines,
    capabilities
  });
}

export function createEngineRunners(deps = {}) {
  const registry = deps.registry || createAdapterRegistry();
  const runHyperFrames = deps.renderHyperFramesProject || renderHyperFramesProject;
  const runThreeJs = deps.renderThreeJsScene || renderThreeJsScene;
  const runBlender = deps.renderBlenderScene || renderBlenderScene;
  const runEffectCraft = deps.renderEffectCraftScene || renderEffectCraftScene;
  const runMixed = deps.renderMixedProject || renderMixedProject;

  const progressHooks = ctx => ({
    onProgress: info => {
      if (info && typeof info.progress === 'number') {
        void ctx.heartbeat?.({
          progress: Math.max(25, Math.min(85, Math.round(info.progress))),
          currentStage: info.stage || 'rendering'
        });
      }
    },
    onLine: ({ text }) => {
      const line = String(text || '').trim();
      if (line) void ctx.heartbeat?.({ log: line.slice(0, 300) });
    }
  });

  const attemptOf = ctx => {
    const n = ctx?.job?.attempt || ctx?.job?.attempts || 1;
    return Number.isInteger(n) && n > 0 ? n : 1;
  };

  return {
    registry,
    supportedEngines: SUPPORTED_RENDER_ENGINES,
    runners: {
      async hyperframes(ctx) {
        const { project, projectDir, job, signal } = ctx;
        const outputRoot = ctx.outputRoot || path.join(projectDir, 'renders');
        const hasAudio = Boolean(project?.audio?.tracks?.length || project?.scenes?.some(s => s?.audioCues?.length));
        const audioInputs = hasAudio ? await audioInputsFromProject(project, path.join(projectDir, 'project.json')) : [];
        return await runHyperFrames(project, {
          projectRoot: projectDir,
          outputRoot,
          quality: job.quality || 'draft',
          workers: 1,
          useCache: true,
          jobId: job.id,
          attempt: attemptOf(ctx),
          audioInputs,
          skipDiskPreflight: ctx.skipDiskPreflight === true,
          skipTelemetry: ctx.skipTelemetry === true,
          signal,
          ...progressHooks(ctx)
        });
      },
      async threejs(ctx) {
        const { project, projectDir, job, signal } = ctx;
        const scene = selectTargetScene(project, 'threejs', ctx.sceneId || job.sceneId || null);
        const outputRoot = ctx.outputRoot || path.join(projectDir, 'renders');
        return await runThreeJs(project, scene.id, {
          projectRoot: projectDir,
          outputRoot,
          quality: job.quality || 'draft',
          jobId: job.id,
          attempt: attemptOf(ctx),
          skipDiskPreflight: ctx.skipDiskPreflight === true,
          skipTelemetry: ctx.skipTelemetry === true,
          signal,
          ...progressHooks(ctx)
        });
      },
      async blender(ctx) {
        const { project, projectDir, job, signal } = ctx;
        const scene = selectTargetScene(project, 'blender', ctx.sceneId || job.sceneId || null);
        return await runBlender(project, scene, {
          projectRoot: projectDir,
          quality: job.quality || 'draft',
          threads: 2,
          signal,
          ...progressHooks(ctx)
        });
      },
      async effectcraft(ctx) {
        const { project, projectDir, job, signal } = ctx;
        const scene = selectTargetScene(project, 'effectcraft', ctx.sceneId || job.sceneId || null);
        const outputRoot = ctx.outputRoot || path.join(projectDir, 'renders');
        return await runEffectCraft(project, scene.id, {
          projectRoot: projectDir,
          outputRoot,
          quality: job.quality || 'draft',
          signal,
          ...progressHooks(ctx)
        });
      },
      async mixed(ctx) {
        const { project, projectDir, job, signal } = ctx;
        const outputRoot = ctx.outputRoot || path.join(projectDir, 'renders');
        return await runMixed(project, {
          projectRoot: projectDir,
          outputRoot,
          quality: job.quality || 'draft',
          threads: 2,
          jobId: job.id,
          attempt: attemptOf(ctx),
          skipDiskPreflight: ctx.skipDiskPreflight === true,
          skipTelemetry: ctx.skipTelemetry === true,
          signal,
          ...progressHooks(ctx)
        });
      }
    }
  };
}

export async function dispatchEngineRender(engine, ctx, engineRunnerSet = null) {
  const key = String(engine || '').trim().toLowerCase();
  if (UNIMPLEMENTED_ENGINES.has(key)) {
    throw createEngineError(
      'ENGINE_NOT_IMPLEMENTED',
      `Engine "${key}" is a capability-gated stub and is not implemented for queued local rendering.`,
      key
    );
  }
  const activeSet = engineRunnerSet || createEngineRunners();
  const adapter = activeSet.adapters?.[key];
  const handler = activeSet.runners?.[key];
  if (!adapter?.implementation && typeof handler !== 'function') {
    throw createEngineError(
      'ENGINE_RUNNER_UNSUPPORTED',
      `Queued engine "${key || '(empty)'}" is not supported by the local render queue. Supported engines: ${SUPPORTED_RENDER_ENGINES.join(', ')}.`,
      key
    );
  }

  const jobId = typeof ctx?.job?.id === 'string' && ctx.job.id.trim() ? ctx.job.id.trim() : null;
  const attemptRaw = ctx?.job?.attempt || ctx?.job?.attempts || 1;
  const attempt = Number.isInteger(attemptRaw) && attemptRaw > 0 ? attemptRaw : 1;
  const outputRoot = ctx?.outputRoot || (ctx?.projectDir ? path.join(ctx.projectDir, 'renders') : null);
  const evidenceDir = outputRoot && jobId ? resolveAttemptEvidenceDir(outputRoot, { jobId, attempt }) : null;
  const diskCheck = activeSet.checkDiskHeadroom || checkDiskHeadroom;
  const telemetryFactory = activeSet.createTelemetryLogger || createTelemetryLogger;
  const telemetry = evidenceDir
    ? telemetryFactory(path.join(evidenceDir, 'telemetry.jsonl'), { baseFields: { jobId, attempt, engine: key } })
    : null;

  const startedAt = Date.now();
  const shouldPreflight = Boolean(outputRoot) && ctx?.skipDiskPreflight !== true && (ctx?.minFreeBytes !== undefined || Boolean(evidenceDir));
  try {
    if (shouldPreflight) {
      const disk = await diskCheck(outputRoot, ctx?.minFreeBytes !== undefined ? { minFreeBytes: ctx.minFreeBytes } : undefined);
      telemetry?.log('preflight_disk_ok', { freeBytes: disk.freeBytes, minFreeBytes: disk.minFreeBytes });
    }
    telemetry?.log('dispatch_start', { quality: ctx?.job?.quality || 'draft', projectId: ctx?.project?.project?.id || null });

    const enrichedCtx = evidenceDir
      ? { ...ctx, outputRoot, skipDiskPreflight: true, skipTelemetry: true }
      : ctx;

    let result;
    if (adapter?.implementation) {
      try {
        result = await adapter.implementation.render(enrichedCtx.project, {
          ...enrichedCtx,
          projectRoot: enrichedCtx.projectDir,
          outputRoot: enrichedCtx.outputRoot,
          jobId: enrichedCtx.job?.id,
          attempt,
          quality: enrichedCtx.job?.quality || 'draft'
        });
      } finally {
        await adapter.implementation.dispose?.();
      }
    } else {
      try {
        result = await handler(enrichedCtx);
      } finally {
        if (typeof activeSet.onDispose === 'function') await activeSet.onDispose(key);
      }
    }

    telemetry?.log('dispatch_complete', {
      durationMs: Date.now() - startedAt,
      verified: result?.verified === true
    });
    return result;
  } catch (err) {
    telemetry?.log('dispatch_failed', {
      durationMs: Date.now() - startedAt,
      code: typeof err?.code === 'string' ? err.code : 'RENDER_FAILED',
      message: String(err?.message || err).slice(0, 400)
    });
    throw err;
  } finally {
    await telemetry?.flush?.();
  }
}
