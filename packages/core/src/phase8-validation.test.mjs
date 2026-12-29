import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProject } from './validate-project.mjs';
import { computeClonerInstances } from './cloner.mjs';

function makeDoc(sceneOverrides = {}, layerOverrides = {}) {
  return {
    schemaVersion: '1.0.0',
    project: { id: 'p8-core', name: 'P8 Core', objective: 'Test', frameRate: { numerator: 30, denominator: 1 }, canvas: { width: 1920, height: 1080 }, totalDurationFrames: 90 },
    creative: { concept: 'c', audience: 'a', message: 'm' },
    scenes: [{
      id: 's1', name: 'One', intent: 'Test', durationFrames: 90,
      ...sceneOverrides,
      layers: [{
        id: 'l1', kind: 'text',
        content: { text: 'Hello' },
        typography: { family: 'Inter', sizePx: 64 },
        ...layerOverrides
      }]
    }],
    delivery: { targets: [{ id: 'master', width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 } }] }
  };
}

test('validateProject accepts valid Phase 8 fields and rejects malformed/injection inputs', () => {
  const valid = validateProject(makeDoc(
    { camera: { movement: 'push-in', depthOfField: { enabled: true, focusDistance: 5, aperture: 0.03, maxBlur: 0.02 } } },
    {
      typography: { family: 'Inter', sizePx: 64, splitText: { mode: 'chars', staggerFrames: 2 }, variationSettings: { wght: 650, wdth: 105 } },
      motion: { path: { d: 'M 0 0 Q 100 -50 200 0', autoRotate: true, startOffset: 0.1, endOffset: 0.9 } },
      cloner: { mode: 'radial', count: 8, radius: 140, staggerFrames: 1, jitter: 4 }
    }
  ));
  assert.equal(valid.valid, true, JSON.stringify(valid.issues));

  const bad = validateProject(makeDoc(
    { camera: { depthOfField: { focusDistance: -2, aperture: 2, maxBlur: 0.9 } } },
    {
      typography: { family: 'Inter', sizePx: 64, splitText: { mode: 'syllables', staggerFrames: 999 }, variationSettings: { 'bad!': 500 } },
      motion: { path: { d: 'javascript:alert(1)', startOffset: 1.5 } },
      cloner: { mode: 'spiral', count: 999 }
    }
  ));
  assert.equal(bad.valid, false);
  const codes = new Set(bad.issues.map(i => i.code));
  assert.ok(codes.has('INVALID_DOF_FOCUS'));
  assert.ok(codes.has('INVALID_DOF_APERTURE'));
  assert.ok(codes.has('INVALID_DOF_MAX_BLUR'));
  assert.ok(codes.has('INVALID_SPLIT_TEXT_MODE'));
  assert.ok(codes.has('INVALID_SPLIT_STAGGER'));
  assert.ok(codes.has('INVALID_FONT_AXIS_TAG'));
  assert.ok(codes.has('INVALID_MOTION_PATH_D'));
  assert.ok(codes.has('INVALID_MOTION_PATH_OFFSET'));
  assert.ok(codes.has('INVALID_CLONER_MODE'));
  assert.ok(codes.has('INVALID_CLONER_COUNT'));
});

test('computeClonerInstances is deterministic, bounded, and supports linear, grid, radial', () => {
  const a = computeClonerInstances({ mode: 'linear', count: 4, spacingX: 50, seed: 11, jitter: 5 });
  const b = computeClonerInstances({ mode: 'linear', count: 4, spacingX: 50, seed: 11, jitter: 5 });
  assert.deepEqual(a, b);
  assert.equal(a.instances.length, 4);

  const grid = computeClonerInstances({ mode: 'grid', count: 5, cols: 3, spacingX: 40, spacingY: 30 });
  assert.equal(grid.instances[3].x, 0);
  assert.equal(grid.instances[3].y, 30);

  const radial = computeClonerInstances({ mode: 'radial', count: 4, radius: 100, startAngle: 0, endAngle: 360 });
  assert.ok(Math.abs(radial.instances[0].x - 100) < 0.01);
  assert.ok(Math.abs(radial.instances[1].y - 100) < 0.01);

  const capped = computeClonerInstances({ mode: 'linear', count: 50 }, { maxCount: 10 });
  assert.equal(capped.instances.length, 10);
  assert.equal(capped.truncated, true);
});
