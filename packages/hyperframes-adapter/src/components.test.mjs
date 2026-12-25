import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildDesignComponent, COMPONENT_LIBRARY } from './components.mjs';
import { compileHyperFramesProject } from './index.mjs';
import { validateProject } from '../../core/src/index.mjs';

test('all reusable design components emit valid composite IR and compile cleanly', async () => {
  const brand = { colors: { primary: '#38bdf8', accent: '#22c55e', surface: '#0f172a', text: '#f8fafc', muted: '#cbd5e1', background: '#020617' }, fonts: { display: 'Arial', body: 'Arial' } };
  const canvas = { width: 1280, height: 720, safeAreaPercent: 5 };
  const layers = [
    buildDesignComponent('title-card', { id: 'tc', headline: 'Ship Faster', subtitle: 'Built for teams', brand, canvas, durationFrames: 30 }),
    buildDesignComponent('lower-third', { id: 'lt', name: 'Alex Rivera', title: 'Producer', brand, canvas, durationFrames: 30 }),
    buildDesignComponent('cta-banner', { id: 'cta', headline: 'Try Motion Studio', buttonLabel: 'Start', brand, canvas, durationFrames: 30 }),
    buildDesignComponent('stat-callout', { id: 'stat', value: '5x', label: 'Faster iterations', brand, canvas, durationFrames: 30 }),
    buildDesignComponent('quote-card', { id: 'quote', quote: 'Clean and deterministic.', attribution: 'QA', brand, canvas, durationFrames: 30 })
  ];
  assert.equal(Object.keys(COMPONENT_LIBRARY).length, 5);
  assert.throws(() => buildDesignComponent('nonexistent', {}), /Unknown design component/);
  const project = {
    schemaVersion: '1.0.0',
    project: { id: 'comp-lib', name: 'Component Test', objective: 'Validate components', frameRate: { numerator: 30, denominator: 1 }, canvas, totalDurationFrames: 30 },
    creative: { concept: 'Components', audience: 'Devs', message: 'Reusable' },
    brand, assets: [],
    scenes: [{ id: 's1', name: 'Showcase', intent: 'All components', durationFrames: 30, layers }],
    delivery: { targets: [{ id: 'master', format: 'mp4', width: 1280, height: 720, frameRate: { numerator: 30, denominator: 1 } }] }
  };
  assert.equal(validateProject(project).valid, true);
  const out = await mkdtemp(path.join(os.tmpdir(), 'motion-comp-'));
  try {
    const compiled = await compileHyperFramesProject(project, { outputDir: out, sourceRoot: out });
    assert.equal(compiled.manifest.scenes.length, 1);
  } finally { await rm(out, { recursive: true, force: true }); }
});
