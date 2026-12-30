import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeScenes } from '../../core/src/index.mjs';
import { createAdapterRegistry } from '../../adapter-registry/src/index.mjs';
import {
  SUPPORTED_RENDER_ENGINES,
  createEngineRunners,
  dispatchEngineRender,
  resolveRegistryRouting
} from '../src/engine-runners.mjs';
import { readTelemetryEvents } from '../src/telemetry-log.mjs';
import { createRenderJobsRoutes } from '../../../apps/local-runtime/src/render-jobs-routes.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SAMPLE_PROJECT = JSON.parse(readFileSync(path.join(REPO_ROOT, 'templates/startup-ad/project.json'), 'utf8'));

test('dispatchEngineRender routes all 5 supported engines and rejects stubs/unknowns clearly', async () => {
  assert.deepEqual([...SUPPORTED_RENDER_ENGINES], ['hyperframes', 'threejs', 'blender', 'effectcraft', 'mixed']);
  const called = [];
  const project = structuredClone(SAMPLE_PROJECT);
  project.scenes[0].layers.push(
    { id: 't3', kind: '3d', engineHint: 'threejs', content: {} },
    { id: 'b3', kind: '3d', engineHint: 'blender', content: {} },
    { id: 'ec', kind: 'shape', engineHint: 'effectcraft', content: {} }
  );

  const runnerSet = createEngineRunners({
    renderHyperFramesProject: async (_p, opts) => { called.push(['hyperframes', opts.jobId, opts.attempt]); return { verified: true, output: '/hf.mp4' }; },
    renderThreeJsScene: async (_p, sceneId, opts) => { called.push(['threejs', sceneId, opts.jobId]); return { verified: true, output: '/t3.mp4' }; },
    renderBlenderScene: async (_p, scene, opts) => { called.push(['blender', scene.id, opts.threads]); return { verified: true, output: '/b3.png' }; },
    renderEffectCraftScene: async (_p, sceneId) => { called.push(['effectcraft', sceneId]); return { verified: true, output: '/ec.mp4' }; },
    renderMixedProject: async (_p, opts) => { called.push(['mixed', opts.jobId, opts.attempt]); return { verified: true, output: '/mix.mp4' }; }
  });

  const baseCtx = { project, projectDir: '/tmp/proj', job: { id: 'rjob-7', quality: 'draft', attempt: 2 }, signal: new AbortController().signal };
  for (const engine of SUPPORTED_RENDER_ENGINES) {
    const receipt = await dispatchEngineRender(engine, baseCtx, runnerSet);
    assert.equal(receipt.verified, true);
  }
  assert.deepEqual(called, [
    ['hyperframes', 'rjob-7', 2],
    ['threejs', project.scenes[0].id, 'rjob-7'],
    ['blender', project.scenes[0].id, 2],
    ['effectcraft', project.scenes[0].id],
    ['mixed', 'rjob-7', 2]
  ]);

  await assert.rejects(
    () => dispatchEngineRender('pixijs', baseCtx, runnerSet),
    err => err?.code === 'ENGINE_NOT_IMPLEMENTED' && err?.retryable === false
  );
  await assert.rejects(
    () => dispatchEngineRender('remotion', baseCtx, runnerSet),
    err => err?.code === 'ENGINE_NOT_IMPLEMENTED' && err?.retryable === false
  );
  await assert.rejects(
    () => dispatchEngineRender('mystery-engine', baseCtx, runnerSet),
    err => err?.code === 'ENGINE_RUNNER_UNSUPPORTED' && err?.retryable === false
  );
});

test('adapter-registry capabilities drive routeScenes without duplicating maps in core (TD-ARCH-03)', () => {
  const registry = createAdapterRegistry();
  const caps = registry.resolveEngineCapabilities();
  assert.ok(Array.isArray(caps.hyperframes) && caps.hyperframes.includes('kinetic-typography'));
  assert.ok(Array.isArray(caps.effectcraft) && caps.effectcraft.includes('lottie-export'));

  const project = structuredClone(SAMPLE_PROJECT);
  project.scenes[0].layers.push({
    id: 'custom-cap-layer',
    kind: 'shape',
    engineHint: 'effectcraft',
    requiredCapabilities: ['lottie-export']
  });

  // Injected registry capabilities recognize 'lottie-export' without warning
  const routed = resolveRegistryRouting(project, { registry });
  assert.equal(routed.issues.some(i => i.code === 'CAPABILITY_UNMAPPED' && i.layerId === 'custom-cap-layer'), false);

  // Explicit custom capabilities override also works cleanly with zero core deps
  const customRouted = routeScenes(project, {
    availableEngines: ['hyperframes', 'effectcraft'],
    capabilities: { hyperframes: ['2d-motion'], effectcraft: ['custom-vfx'] }
  });
  assert.equal(customRouted.issues.some(i => i.code === 'CAPABILITY_UNMAPPED' && i.layerId === 'custom-cap-layer'), true);
});

test('render-jobs-routes enforces strict verified === true (missing verified becomes false)', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ms-rjr-strict-'));
  const projectsRoot = path.join(tmpRoot, 'projects');
  const configDir = path.join(tmpRoot, 'config');
  await mkdir(path.join(projectsRoot, 'strict-demo'), { recursive: true });
  await mkdir(configDir, { recursive: true });
  const proj = structuredClone(SAMPLE_PROJECT);
  proj.project.id = 'strict-demo';
  await writeFile(path.join(projectsRoot, 'strict-demo', 'project.json'), JSON.stringify(proj), 'utf8');

  const routes = createRenderJobsRoutes({
    projectsRoot,
    configDir,
    send: () => {},
    readJson: async () => ({}),
    engineRunnerDeps: {
      renderHyperFramesProject: async () => ({ output: '/tmp/unverified.mp4' }) // verified intentionally omitted
    }
  });
  try {
    const { job } = await routes.queue.enqueue({ projectId: 'strict-demo', engine: 'hyperframes', idempotencyKey: 'strict-1' });
    await routes.queue.waitForIdle();
    const done = await routes.queue.get(job.id);
    assert.equal(done.artifact?.verified, false);
    assert.equal(done.artifact?.verificationStatus, 'unverified');
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test('dispatchEngineRender runs disk preflight and writes telemetry.jsonl across all 5 engines', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ms-dispatch-tel-'));
  try {
    const project = structuredClone(SAMPLE_PROJECT);
    project.scenes[0].layers.push(
      { id: 't3', kind: '3d', engineHint: 'threejs', content: {} },
      { id: 'b3', kind: '3d', engineHint: 'blender', content: {} },
      { id: 'ec', kind: 'shape', engineHint: 'effectcraft', content: {} }
    );
    const outputRoot = path.join(tmpRoot, 'renders');
    const preflightCalls = [];
    const seenSkipFlags = [];
    const runnerSet = {
      ...createEngineRunners({
        renderHyperFramesProject: async (_p, opts) => {
          seenSkipFlags.push([opts.skipDiskPreflight, opts.skipTelemetry]);
          return { verified: true, output: '/hf.mp4' };
        },
        renderThreeJsScene: async () => ({ verified: true, output: '/t3.mp4' }),
        renderBlenderScene: async () => ({ verified: true, output: '/b3.png' }),
        renderEffectCraftScene: async () => ({ verified: true, output: '/ec.mp4' }),
        renderMixedProject: async () => ({ verified: true, output: '/mix.mp4' })
      }),
      checkDiskHeadroom: async targetDir => {
        preflightCalls.push(targetDir);
        return { ok: true, checkedPath: targetDir, freeBytes: 10_000_000_000, minFreeBytes: 1024 };
      }
    };

    for (const engine of SUPPORTED_RENDER_ENGINES) {
      const jobId = `rjob-${engine}`;
      const receipt = await dispatchEngineRender(
        engine,
        { project, projectDir: tmpRoot, outputRoot, job: { id: jobId, quality: 'draft', attempt: 1 }, signal: new AbortController().signal },
        runnerSet
      );
      assert.equal(receipt.verified, true);
      const events = await readTelemetryEvents(path.join(outputRoot, 'jobs', jobId, 'attempt-1', 'telemetry.jsonl'));
      assert.deepEqual(events.map(e => e.event), ['preflight_disk_ok', 'dispatch_start', 'dispatch_complete']);
      assert.ok(events.every(e => e.engine === engine && e.jobId === jobId));
    }
    assert.equal(preflightCalls.length, 5);
    assert.deepEqual(seenSkipFlags, [[true, true]]);

    // Failing disk preflight aborts before invoking the engine runner and logs dispatch_failed
    let runnerCalled = false;
    const failingSet = {
      ...createEngineRunners({
        renderBlenderScene: async () => { runnerCalled = true; return { verified: true }; }
      }),
      checkDiskHeadroom: async () => {
        const err = new Error('No space');
        err.code = 'INSUFFICIENT_DISK_SPACE';
        throw err;
      }
    };
    await assert.rejects(
      () => dispatchEngineRender('blender', { project, projectDir: tmpRoot, outputRoot, job: { id: 'rjob-full', attempt: 1 } }, failingSet),
      err => err?.code === 'INSUFFICIENT_DISK_SPACE'
    );
    assert.equal(runnerCalled, false);
    const failEvents = await readTelemetryEvents(path.join(outputRoot, 'jobs', 'rjob-full', 'attempt-1', 'telemetry.jsonl'));
    assert.deepEqual(failEvents.map(e => e.event), ['dispatch_failed']);
    assert.equal(failEvents[0].code, 'INSUFFICIENT_DISK_SPACE');
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
