import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLENDER_MATERIAL_PRESETS,
  CYCLES_PROFILES,
  GEOMETRY_NODE_RECIPES,
  buildBlenderSceneSpec,
  parseBlenderRenderLogLine,
  resolveMaterialPreset,
  validateCyclesSettings,
  validateGeometryNodesRecipe
} from './index.mjs';

function makeProject(sceneOverrides = {}, contentOverrides = {}) {
  return {
    schemaVersion: '1.0.0',
    project: { id: 'p10-blender', name: 'P10 Blender', objective: 'Test Cycles + GeoNodes + presets', frameRate: { numerator: 30, denominator: 1 }, canvas: { width: 1280, height: 720 }, totalDurationFrames: 30 },
    brand: { colors: { primary: '#38bdf8' } },
    scenes: [{
      id: 'b-scene', name: 'Cycles Scene', durationFrames: 30,
      outputContract: { renderer: 'cycles', alpha: true },
      production: { cycles: { device: 'CPU', samples: 96, maxBounces: 8, denoising: true, adaptiveSampling: true, threads: 2 } },
      ...sceneOverrides,
      layers: [{
        id: 'hero-geo', kind: '3d', engineHint: 'blender',
        content: {
          primitive: 'torus',
          materialPreset: 'brushed-metal',
          geometryNodes: { recipe: 'radial-array', count: 8, radius: 3.5 },
          ...contentOverrides
        }
      }]
    }]
  };
}

test('Phase 10 Cycles profiles, thread clamping, material presets, and Geo Nodes recipes', () => {
  assert.equal(CYCLES_PROFILES.final.samples, 256);
  assert.equal(validateCyclesSettings({ samples: 64, threads: 2 }).threads, 2);
  assert.throws(() => validateCyclesSettings({ threads: 8 }), /bounded to 1 or 2/);
  assert.throws(() => validateCyclesSettings({ device: 'QUANTUM' }), /CPU or GPU/);

  assert.ok(Object.keys(BLENDER_MATERIAL_PRESETS).length >= 6);
  const metal = resolveMaterialPreset('brushed-metal', { roughness: 0.2 });
  assert.equal(metal.material.metallic, 0.92);
  assert.equal(metal.material.roughness, 0.2);
  assert.throws(() => resolveMaterialPreset('unknown-mat'), /Unsupported Blender material preset/);

  assert.deepEqual([...GEOMETRY_NODE_RECIPES], ['scatter-grid', 'radial-array', 'bevel-extrude', 'smooth-subdiv']);
  assert.deepEqual(validateGeometryNodesRecipe({ recipe: 'scatter-grid', countX: 4, countY: 3, spacing: 2 }), { recipe: 'scatter-grid', countX: 4, countY: 3, spacing: 2 });
  assert.throws(() => validateGeometryNodesRecipe({ recipe: 'exec-python', code: 'import os' }), /Arbitrary node Python is disallowed/);

  const spec = buildBlenderSceneSpec(makeProject(), makeProject().scenes[0], { outputDirectory: '/tmp/out', metadataPath: '/tmp/meta.json', quality: 'high' });
  assert.equal(spec.renderer, 'cycles');
  assert.equal(spec.cycles.samples, 96);
  assert.equal(spec.objects[0].material.metallic, 0.92);
  assert.equal(spec.objects[0].color, '#9aa4b2');
  assert.equal(spec.objects[0].geometryNodes.recipe, 'radial-array');
});

test('parseBlenderRenderLogLine extracts frame, samples, remaining time, and saved paths', () => {
  const sampling = parseBlenderRenderLogLine('Fra:12 Mem:128.4M | Time:00:04.12 | Remaining:00:08.00 | Sample 32/64', 24);
  assert.equal(sampling.stage, 'sampling');
  assert.equal(sampling.frame, 12);
  assert.equal(sampling.sample, 32);
  assert.equal(sampling.totalSamples, 64);
  assert.equal(sampling.remaining, '00:08.00');
  assert.equal(sampling.percent, 52);

  const saved = parseBlenderRenderLogLine("Saved: '/tmp/out/frame_0012.png'");
  assert.equal(saved.stage, 'frame-saved');
  assert.equal(saved.savedPath, '/tmp/out/frame_0012.png');
  assert.equal(parseBlenderRenderLogLine('   '), null);
});
