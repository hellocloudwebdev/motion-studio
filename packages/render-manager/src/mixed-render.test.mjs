import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyMixedScenes, validateContiguousSceneTimeline, buildBlenderSegmentPlan, mixedRenderLimitations, renderMixedProject } from './mixed-render.mjs';

function plan(sceneId, engines) {
  return { sceneId, tasks: engines.map((engine, index) => ({ taskId: sceneId + ':' + engine + ':' + index, engine, layerIds: ['layer-' + index], sequence: index })) };
}

test('classifies whole-scene engine tasks and rejects mixed-engine scenes for v1', () => {
  const classification = classifyMixedScenes([
    plan('scene-01', ['hyperframes']),
    plan('scene-02', ['blender']),
    plan('scene-03', ['threejs']),
    plan('scene-04', ['hyperframes']),
    plan('scene-05', ['effectcraft'])
  ]);
  assert.deepEqual(classification.hyperframes, ['scene-01', 'scene-04']);
  assert.deepEqual(classification.blender, ['scene-02']);
  assert.deepEqual(classification.threejs, ['scene-03']);
  assert.deepEqual(classification.effectcraft, ['scene-05']);
  assert.deepEqual(classification.composite, []);
  assert.deepEqual(classification.unsupported, []);

  const multi = classifyMixedScenes([
    plan('comp-01', ['hyperframes', 'blender']),
    plan('comp-02', ['hyperframes', 'threejs']),
    plan('bad-01', ['hyperframes', 'effectcraft'])
  ], { allowMultiEngine: true });
  assert.deepEqual(multi.composite.map(({ sceneId, baseEngine, overlayEngines }) => ({ sceneId, baseEngine, overlayEngines })), [
    { sceneId: 'comp-01', baseEngine: 'hyperframes', overlayEngines: ['blender'] },
    { sceneId: 'comp-02', baseEngine: 'hyperframes', overlayEngines: ['threejs'] }
  ]);
  assert.deepEqual(multi.unsupported, [{ sceneId: 'bad-01', reason: 'overlay-engine-lacks-alpha', engines: ['hyperframes', 'effectcraft'] }]);

  const mixed = classifyMixedScenes([plan('scene-02', ['hyperframes', 'blender'])]);
  assert.deepEqual(mixed.hyperframes, []);
  assert.deepEqual(mixed.blender, []);
  assert.deepEqual(mixed.threejs, []);
  assert.deepEqual(mixed.unsupported, [{ sceneId: 'scene-02', reason: 'multi-engine-scene', engines: ['hyperframes', 'blender'] }]);

  const outside = classifyMixedScenes([plan('scene-05', ['ffmpeg']), plan('scene-06', [])]);
  assert.deepEqual(outside.unsupported.map(item => [item.sceneId, item.reason]), [
    ['scene-05', 'engine-unsupported-in-v1'],
    ['scene-06', 'no-engine-tasks']
  ]);
});

test('mixed assembly tiles gap-free with an explicit editorial origin', () => {
  const timeline = validateContiguousSceneTimeline([
    { id: 'scene-01', durationFrames: 60 },
    { id: 'scene-02', startFrame: 60, durationFrames: 60 },
    { id: 'scene-03', durationFrames: 60 }
  ]);
  assert.deepEqual(timeline, [
    { sceneId: 'scene-01', startFrame: 0, durationFrames: 60 },
    { sceneId: 'scene-02', startFrame: 60, durationFrames: 60 },
    { sceneId: 'scene-03', startFrame: 120, durationFrames: 60 }
  ]);
  // An explicit non-zero editorial origin (e.g. a trimmed cut starting at
  // frame 30 of the master timeline) is accepted when tiling stays gap-free.
  const offset = validateContiguousSceneTimeline([
    { id: 'scene-01', startFrame: 30, durationFrames: 45 },
    { id: 'scene-02', startFrame: 75, durationFrames: 45 }
  ]);
  assert.deepEqual(offset, [
    { sceneId: 'scene-01', startFrame: 30, durationFrames: 45 },
    { sceneId: 'scene-02', startFrame: 75, durationFrames: 45 }
  ]);
  assert.throws(() => validateContiguousSceneTimeline([{ id: 'a', durationFrames: 60 }, { id: 'b', durationFrames: 60, startFrame: 90 }]), /gap-free tiling/);
  assert.throws(() => validateContiguousSceneTimeline([{ id: 'a', durationFrames: 60 }, { id: 'b', durationFrames: 60, startFrame: 30 }]), /Overlap/);
  assert.throws(() => validateContiguousSceneTimeline([{ id: 'a', durationFrames: 60, startFrame: -12 }]), /editorial origin/);
  assert.throws(() => validateContiguousSceneTimeline([{ id: 'a', durationFrames: 60, startFrame: 30.5 }]), /editorial origin/);
  assert.throws(() => validateContiguousSceneTimeline([{ id: 'a', durationFrames: 0 }]), /positive integer durationFrames/);
  assert.throws(() => validateContiguousSceneTimeline([{ durationFrames: 60 }]), /non-empty id/);
  assert.throws(() => validateContiguousSceneTimeline([]), /at least one renderable scene/);
  const withGap = validateContiguousSceneTimeline([
    { id: 'scene-01', startFrame: 0, durationFrames: 30 },
    { id: 'scene-02', startFrame: 45, durationFrames: 30 }
  ], { allowGaps: true });
  assert.deepEqual(withGap, [
    { sceneId: 'scene-01', startFrame: 0, durationFrames: 30 },
    { kind: 'gap', sceneId: '__gap-30-45', startFrame: 30, durationFrames: 15 },
    { sceneId: 'scene-02', startFrame: 45, durationFrames: 30 }
  ]);
  assert.throws(() => validateContiguousSceneTimeline([
    { id: 'scene-01', startFrame: 0, durationFrames: 30 },
    { id: 'scene-02', startFrame: 20, durationFrames: 30 }
  ], { allowGaps: true }), /Overlap/);
});

test('blender frame sequences encode into deterministic MP4 segments matching the IR contract', () => {
  const plan = buildBlenderSegmentPlan({ framesDirectory: 'engines/blender/scene-02/frames', frameCount: 60, output: 'renders/mixed/segments/scene-02.mp4', fps: { numerator: 30, denominator: 1 } });
  assert.equal(plan.executable, 'ffmpeg');
  assert.ok(Array.isArray(plan.args));
  assert.deepEqual(plan.args.slice(0, 4), ['-hide_banner', '-y', '-framerate', '30']);
  assert.ok(plan.args.includes('-frames:v'));
  assert.ok(plan.args.includes('60'));
  assert.ok(plan.args.includes('-r'));
  assert.ok(plan.args.includes('30'));
  assert.ok(plan.args.join(' ').includes('frame_%04d.png'));
  assert.throws(() => buildBlenderSegmentPlan({ framesDirectory: '', frameCount: 60, output: 'x.mp4', fps: { numerator: 30, denominator: 1 } }), /framesDirectory/);
  assert.throws(() => buildBlenderSegmentPlan({ framesDirectory: 'frames', frameCount: 1.5, output: 'x.mp4', fps: { numerator: 30, denominator: 1 } }), /positive integer/);
  assert.throws(() => buildBlenderSegmentPlan({ framesDirectory: 'frames', frameCount: 60, output: 'x.mp4', fps: { numerator: 30000, denominator: 0 } }), /positive integer rational/);
});

test('renderMixedProject rejects malformed or missing audioInputs before any scene renders', async () => {
  const project = { project: { id: 'audio-guard', revision: 1, frameRate: { numerator: 30, denominator: 1 }, canvas: { width: 64, height: 36 } }, scenes: [{ id: 'scene-01', durationFrames: 30 }] };
  await assert.rejects(() => renderMixedProject(project, { audioInputs: 'narration.wav' }), /audioInputs must be an array/);
  await assert.rejects(() => renderMixedProject(project, { audioInputs: [{ path: '' }] }), /non-empty path/);
  await assert.rejects(() => renderMixedProject(project, { audioInputs: [{ path: 'Z:/definitely-missing/narration.wav', offsetSeconds: 0 }] }), /Audio input file is missing/);
  await assert.rejects(() => renderMixedProject(project, { audioInputs: [{ path: 'sfx.wav', volume: 99 }] }), /gain/);
});

test('mixed limitations supersede ASSEMBLY_IS_VIDEO_ONLY when audio is mixed at assembly', () => {
  assert.ok(mixedRenderLimitations(false).some(item => item.code === 'ASSEMBLY_IS_VIDEO_ONLY'));
  const withAudio = mixedRenderLimitations(true);
  assert.ok(!withAudio.some(item => item.code === 'ASSEMBLY_IS_VIDEO_ONLY'));
  assert.ok(withAudio.some(item => item.code === 'AUDIO_MIXED_AT_ASSEMBLY'));
  assert.ok(withAudio.some(item => item.code === 'SINGLE_SCENE_MULTI_ENGINE_UNSUPPORTED'));
  const compositeAndGap = mixedRenderLimitations(false, { compositeEnabled: true, gapsFilled: true });
  assert.ok(!compositeAndGap.some(item => item.code === 'SINGLE_SCENE_MULTI_ENGINE_UNSUPPORTED'));
  assert.ok(compositeAndGap.some(item => item.code === 'MULTI_ENGINE_COMPOSITING_ACTIVE'));
  assert.ok(compositeAndGap.some(item => item.code === 'GAP_SLATES_INSERTED'));
});
