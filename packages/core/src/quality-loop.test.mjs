import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CREATIVE_QUALITY_PRESETS,
  listCreativeQualityPresets,
  runFrameGroundedReview,
  runQualityImprovementLoop
} from './quality-loop.mjs';

const sampleProject = {
  schemaVersion: '1.0.0',
  project: { id: 'p13', name: 'P13', objective: 'Launch Motion Studio', frameRate: { numerator: 30, denominator: 1 }, canvas: { width: 1920, height: 1080 }, totalDurationFrames: 90 },
  creative: { concept: 'Launch', audience: 'Creators', message: 'Build motion videos locally' },
  scenes: [{ id: 's1', name: 'Hook', intent: 'Hook', startFrame: 0, durationFrames: 90, layers: [{ id: 't1', kind: 'text', content: { text: 'Build motion videos locally' } }] }],
  delivery: { targets: [{ id: 'master', width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 } }] }
};

test('exposes 9 creative quality presets and handles unavailable vs image-capable frame review honestly', async () => {
  assert.equal(listCreativeQualityPresets().length, 9);
  assert.ok(CREATIVE_QUALITY_PRESETS['social-vertical']);
  assert.ok(CREATIVE_QUALITY_PRESETS['data-story']);

  const unavailable = await runFrameGroundedReview({ project: sampleProject, frames: [{ path: 'f0.png' }], presetId: 'cinematic' });
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.reason, 'no-image-capable-provider');
  assert.equal(unavailable.canOverrideDeterministicGates, false);

  const inspected = await runFrameGroundedReview({
    project: sampleProject,
    frames: [{ path: 'f0.png', frame: 0 }],
    presetId: 'editorial-saas',
    imageCapableProvider: async () => ({
      provider: 'vision-test',
      verdict: 'review',
      findings: [{ id: 'f1', severity: 'medium', description: 'Slight headline crowding', frameAtSeconds: 0 }]
    })
  });
  assert.equal(inspected.status, 'inspected');
  assert.equal(inspected.advisoryOnly, true);
  assert.equal(inspected.visualReview.findings.length, 1);
});

test('quality improvement loop caps cycles at <=3 and stops on convergence or flat comparison', async () => {
  let count = 0;
  const converged = await runQualityImprovementLoop({
    initialProject: sampleProject,
    maxCycles: 99,
    inspect: async proj => ({ passed: proj.project.revision === 2, defects: proj.project.revision === 2 ? 0 : 1 }),
    propose: async () => ({ summary: 'Fix text margin', ops: [{ op: 'test' }] }),
    apply: async proj => ({ project: { ...proj, project: { ...proj.project, revision: 2 } } }),
    rerender: async () => ({ defects: 0 }),
    compare: async () => ({ improved: true })
  });
  assert.equal(converged.maxCycles, 3);
  assert.equal(converged.stopReason, 'converged');
  assert.equal(converged.cyclesExecuted, 2);

  const capped = await runQualityImprovementLoop({
    initialProject: sampleProject,
    maxCycles: 5,
    inspect: async () => { count += 1; return { passed: false }; },
    propose: async () => ({ ops: [{ op: 'x' }] }),
    apply: async proj => ({ project: proj }),
    compare: async () => ({ improved: true })
  });
  assert.equal(capped.stopReason, 'max-cycles-reached');
  assert.equal(count, 3);
});
