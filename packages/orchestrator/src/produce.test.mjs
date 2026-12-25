import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runProductionPipeline } from './produce.mjs';

test('runProductionPipeline chains plan -> validate -> route -> QA -> narration -> render -> repair -> editorial -> deliver with checkpoints', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-produce-'));
  const order = [];
  const sampleProject = {
    schemaVersion: '1.0.0',
    project: { id: 'pipe-demo', name: 'Pipe Demo', objective: 'Test end-to-end orchestration', frameRate: { numerator: 30, denominator: 1 }, canvas: { width: 640, height: 360 }, totalDurationFrames: 30, revision: 1 },
    creative: { concept: 'Demo', audience: 'QA', message: 'Works' },
    assets: [],
    scenes: [{ id: 's1', name: 'S1', intent: 'Test', durationFrames: 30, layers: [{ id: 't1', kind: 'text', content: { text: 'Hi' }, typography: { family: 'Arial', sizePx: 32 } }] }],
    delivery: { targets: [{ id: 'master', format: 'mp4', width: 640, height: 360, frameRate: { numerator: 30, denominator: 1 } }] }
  };
  try {
    const outcome = await runProductionPipeline({
      idea: 'Make a short demo video',
      projectRoot: root,
      runId: 'pipe-run-1',
      exportStems: true,
      deps: {
        generateProduction: async () => { order.push('plan'); return { project: sampleProject }; },
        generateNarration: async ({ project }) => { order.push('narration'); return { project }; },
        renderHyperFrames: async () => { order.push('render'); return { engine: 'hyperframes', output: path.join(root, 'master.mp4'), verified: true, productionReady: false }; },
        runRepair: async () => { order.push('repair'); return { exitCode: 0, project: sampleProject, renderManifests: [{ engine: 'hyperframes', output: path.join(root, 'master.mp4'), verified: true, productionReady: true }] }; },
        createEditorialAssembly: () => { order.push('editorial'); return { assemblyVersion: '1.0.0' }; },
        exportEditorialInterchange: async () => { order.push('interchange'); return { fcpxmlPath: path.join(root, 'editorial', 'handoff.fcpxml') }; },
        buildDeliveryPackage: async opts => {
          order.push('deliver');
          assert.equal(opts.exportStems, true);
          assert.equal(opts.requireCompleteLineage, true);
          assert.ok(opts.editorialInterchangePath.endsWith('handoff.fcpxml'));
          return { status: 'accepted', acceptance: { passed: true } };
        }
      }
    });
    assert.equal(outcome.status, 'completed');
    assert.equal(outcome.result.accepted, true);
    assert.deepEqual(order, ['plan', 'narration', 'render', 'repair', 'editorial', 'interchange', 'deliver']);
    assert.equal(outcome.result.stages.length, 7);
  } finally { await rm(root, { recursive: true, force: true }); }
});
