import test from 'node:test';
import assert from 'node:assert/strict';
import { runProjectQA } from './qa.mjs';

test('M1.7 visual QA detects bounds, alignment, clipping, spacing overlap, continuity, transition and checksum issues', () => {
  const project = {
    project: { id: 'qa-visual', canvas: { width: 1280, height: 720 }, totalDurationFrames: 120 },
    assets: [{ id: 'photo', kind: 'image', uri: 'photo.png' }],
    scenes: [
      {
        id: 's1', durationFrames: 60, startFrame: 0, transition: { durationFrames: 60 },
        layers: [
          { id: 't1', kind: 'text', typography: { family: 'Arial', sizePx: 40, lineHeight: 1.2, alignment: 'diagonal' }, transform: { x: 100, y: 100, width: 400, height: 30 } },
          { id: 't2', kind: 'text', typography: { family: 'Arial', sizePx: 24 }, transform: { x: 150, y: 110, width: 400, height: 60 } },
          { id: 'img', kind: 'image', assetId: 'photo', transform: { x: 1200, y: 100, width: 200, height: 200 } }
        ]
      },
      {
        id: 's2', durationFrames: 60, startFrame: 50,
        layers: []
      }
    ]
  };
  const qa = runProjectQA(project, null, { requireAssetChecksums: true });
  const codes = new Set(qa.defects.map(d => d.code));
  assert.equal(qa.passed, false);
  for (const expected of [
    'SCENE_TRANSITION_EXCEEDS_DURATION',
    'TEXT_ALIGNMENT_INVALID',
    'TEXT_CLIPPING_RISK',
    'LAYER_SPACING_OVERLAP',
    'LAYER_OUT_OF_BOUNDS',
    'ASSET_CHECKSUM_MISSING',
    'SCENE_OVERLAP'
  ]) {
    assert.ok(codes.has(expected), 'expected defect code ' + expected + ' in ' + [...codes].join(', '));
  }
});

test('M1.7 visual QA reports continuity gaps as non-blocking low defects', () => {
  const qa = runProjectQA({
    project: { id: 'qa-gap', canvas: { width: 1280, height: 720 }, totalDurationFrames: 90 },
    assets: [],
    scenes: [
      { id: 's1', durationFrames: 30, startFrame: 0, layers: [] },
      { id: 's2', durationFrames: 30, startFrame: 45, layers: [] }
    ]
  });
  assert.equal(qa.passed, true);
  assert.ok(qa.defects.some(d => d.code === 'SCENE_CONTINUITY_GAP' && d.severity === 'low'));
});
