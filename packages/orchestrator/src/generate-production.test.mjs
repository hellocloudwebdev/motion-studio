import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateProductionFromIdea } from './generate-production.mjs';
import { runProductionPipeline } from './produce.mjs';

test('generateProductionFromIdea compiles blank-workspace idea into validated IR, planning artifacts, graph, and host readiness', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ms-p3-idea-'));
  try {
    const out = await generateProductionFromIdea('20s vertical Instagram Reel explaining why ice floats', {
      projectsRoot: root
    });
    assert.equal(out.project.project.canvas.width, 1080);
    assert.equal(out.project.project.canvas.height, 1920);
    assert.equal(out.project.project.totalDurationFrames, 600);
    assert.equal(out.project.scenes.length, 3);
    assert.equal(out.project.scenes.reduce((s, x) => s + x.durationFrames, 0), 600);
    assert.ok(out.executionGraph.nodes.length >= 3);
    assert.equal(out.hostReadiness.ready, false, 'empty hostChecks must report unready honestly');
    assert.ok(out.assumptions.length >= 1);

    const diskProject = JSON.parse(await readFile(out.projectFile, 'utf8'));
    assert.equal(diskProject.project.id, out.projectId);
    const brief = JSON.parse(await readFile(path.join(out.projectRoot, 'planning', 'brief.json'), 'utf8'));
    assert.equal(brief.aspectRatio, '9:16');

    // End-to-end runProductionPipeline with blank-workspace idea via deps.generateProduction
    const pipe = await runProductionPipeline({
      idea: '15s launch teaser for Motion Studio',
      projectRoot: path.join(root, 'pipe-run'),
      autoRepair: false,
      includeInterchange: false,
      deps: {
        generateProduction: async rawIdea => generateProductionFromIdea(rawIdea, {}),
        renderHyperFrames: async () => ({ engine: 'hyperframes', verified: true, productionReady: true })
      }
    });
    const pipeOut = pipe.result || pipe;
    assert.equal(pipeOut.renderManifest.verified, true);
    assert.ok(pipeOut.stages.some(s => s.stage === 'plan'));
    assert.ok(pipeOut.stages.some(s => s.stage === 'render'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
