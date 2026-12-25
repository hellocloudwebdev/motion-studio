import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProject } from './validate-project.mjs';
import { routeScenes } from './route-scenes.mjs';

function baseProject(sceneOverrides = {}, deliveryOverrides = {}) {
  return {
    schemaVersion: '1.0.0',
    project: { id: 'vr-test', name: 'Validator/Router Test', objective: 'Test composite and camera rules.', frameRate: { numerator: 30, denominator: 1 }, canvas: { width: 1280, height: 720 }, totalDurationFrames: 60 },
    creative: { concept: 'Test', audience: 'QA', message: 'Check rules' },
    assets: [],
    scenes: [{ id: 's1', name: 'S1', intent: 'Test', durationFrames: 60, layers: [], ...sceneOverrides }],
    delivery: { targets: [{ id: 'master', format: 'mp4', width: 1280, height: 720, frameRate: { numerator: 30, denominator: 1 } }], ...deliveryOverrides }
  };
}

test('validateProject validates composite children, keyframes, camera movement, subtitles and exportStems', () => {
  const valid = baseProject({
    camera: { movement: 'push-in' },
    layers: [{
      id: 'grp', kind: 'composite', durationFrames: 60,
      children: [
        { id: 'child-1', kind: 'text', content: { text: 'Hi' }, typography: { family: 'Arial', sizePx: 32 }, motion: { keyframes: [{ frame: 0, opacity: 0 }, { frame: 30, opacity: 1 }] } }
      ]
    }]
  }, {
    subtitles: { language: 'en-US', burnSubtitles: true, style: { fontName: 'Arial' } },
    exportStems: { enabled: true, kinds: ['narration', 'music-and-sfx'], audioCodec: 'pcm_s16le', audioSampleRate: 48000 }
  });
  assert.equal(validateProject(valid).valid, true);

  const invalid = baseProject({
    camera: { movement: 'teleport' },
    layers: [{
      id: 'grp', kind: 'composite', durationFrames: 30,
      children: [
        { id: 'grp', kind: 'invalid-kind', motion: { keyframes: [{ frame: 45, opacity: 'bad' }] } }
      ]
    }]
  }, {
    subtitles: { language: 'not valid!', burnSubtitles: 'yes' },
    exportStems: { kinds: ['bogus'], audioCodec: 'flac', audioSampleRate: 12345 }
  });
  const result = validateProject(invalid);
  assert.equal(result.valid, false);
  const codes = new Set(result.issues.map(i => i.code));
  for (const code of [
    'INVALID_CAMERA_MOVEMENT',
    'DUPLICATE_LAYER_ID',
    'UNKNOWN_LAYER_KIND',
    'KEYFRAME_OUT_OF_RANGE',
    'INVALID_KEYFRAME_VALUE',
    'INVALID_SUBTITLE_LANGUAGE',
    'INVALID_SUBTITLE_BURN',
    'INVALID_STEM_KIND',
    'INVALID_STEM_CODEC',
    'INVALID_AUDIO_SAMPLE_RATE'
  ]) {
    assert.ok(codes.has(code), 'expected validator code ' + code + ' in ' + [...codes].join(', '));
  }
});

test('routeScenes inspects composite child layers for engine routing', () => {
  const project = baseProject({
    layers: [{
      id: 'grp', kind: 'composite',
      children: [
        { id: 'label', kind: 'text', typography: { family: 'Arial', sizePx: 32 } },
        { id: 'cube', kind: '3d', engineHint: 'blender' }
      ]
    }]
  });
  const routed = routeScenes(project, { availableEngines: ['hyperframes'] });
  const engines = routed.plans[0].tasks.map(t => t.engine).sort();
  assert.deepEqual(engines, ['blender', 'hyperframes']);
  assert.ok(routed.issues.some(i => i.code === 'ENGINE_UNAVAILABLE' && i.layerId === 'cube' && i.engine === 'blender'));
});
