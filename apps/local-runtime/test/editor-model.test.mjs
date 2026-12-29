import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLONER_MODES,
  EFFECT_PRESETS,
  FINISHING_PRESET_IDS,
  TEXT_SPLIT_MODES,
  alignLayers,
  applyEasing,
  buildCanvasFilterFromEffects,
  deleteScene,
  distributeLayers,
  duplicateLayers,
  duplicateScene,
  evalLayer,
  formatCubicBezier,
  groupSelectedLayers,
  moveKeyframe,
  parseCubicBezier,
  recalcProjectDuration,
  reorderLayer,
  ungroupLayer
} from '../public/editor-model.js';

function makeScene() {
  return {
    id: 's1',
    name: 'Opening',
    durationFrames: 120,
    layers: [
      { id: 'a', kind: 'shape', startFrame: 0, durationFrames: 60, transform: { x: 100, y: 100, width: 100, height: 80 } },
      { id: 'b', kind: 'shape', startFrame: 10, durationFrames: 80, transform: { x: 300, y: 200, width: 100, height: 80 } },
      { id: 'c', kind: 'text', startFrame: 0, durationFrames: 120, transform: { x: 700, y: 150, width: 100, height: 80 }, content: { text: 'Hi' } }
    ]
  };
}

test('editor-model parses/formats cubic-bezier and evaluates keyframes accurately', () => {
  const bz = parseCubicBezier('cubic-bezier(0.25, 0.1, 0.25, 1)');
  assert.deepEqual(bz, { x1: 0.25, y1: 0.1, x2: 0.25, y2: 1 });
  assert.equal(formatCubicBezier(bz), 'cubic-bezier(0.25, 0.1, 0.25, 1)');
  assert.equal(parseCubicBezier('cubic-bezier(1.5, 0, 0.5, 1)'), null);
  assert.ok(Math.abs(applyEasing('cubic-bezier(0.25, 0.1, 0.25, 1)', 0.5) - 0.8024) < 0.02);
  assert.equal(applyEasing('step', 0.5), 0);
  assert.equal(applyEasing('step', 1), 1);

  const ev = evalLayer({
    id: 'k', kind: 'shape', startFrame: 10, durationFrames: 50,
    motion: { keyframes: [{ frame: 0, x: 0 }, { frame: 20, x: 200, easing: 'linear' }] }
  }, 20);
  assert.equal(ev.active, true);
  assert.equal(ev.x, 100);
});

test('editor-model handles reorder, duplicate, group, ungroup, align, and distribute', () => {
  const scene = makeScene();
  assert.equal(reorderLayer(scene, 'a', +1), true);
  assert.deepEqual(scene.layers.map(l => l.id), ['b', 'a', 'c']);
  assert.equal(reorderLayer(scene, 'c', +1), false);

  const dupIds = duplicateLayers(scene, ['a'], { offset: 20 });
  assert.equal(dupIds.length, 1);
  assert.equal(scene.layers.length, 4);

  const groupId = groupSelectedLayers(scene, ['a', 'b']);
  assert.ok(groupId);
  const group = scene.layers.find(l => l.id === groupId);
  assert.equal(group.kind, 'composite');
  assert.equal(group.children.length, 2);
  assert.equal(group.transform.x, 100);

  const ungroupedIds = ungroupLayer(scene, groupId);
  assert.deepEqual(ungroupedIds.sort(), ['a', 'b']);
  assert.equal(scene.layers.find(l => l.id === 'a').transform.x, 100);

  assert.equal(alignLayers(scene, ['a', 'b'], 'left'), true);
  assert.equal(scene.layers.find(l => l.id === 'b').transform.x, 100);
  assert.equal(alignLayers(scene, ['a'], 'center', 1000, 500), true);
  assert.equal(scene.layers.find(l => l.id === 'a').transform.x, 450);

  scene.layers.find(l => l.id === 'a').transform.x = 0;
  scene.layers.find(l => l.id === 'b').transform.x = 50;
  scene.layers.find(l => l.id === 'c').transform.x = 400;
  assert.equal(distributeLayers(scene, ['a', 'b', 'c'], 'x'), true);
  assert.equal(scene.layers.find(l => l.id === 'b').transform.x, 200);
});

test('editor-model moves keyframes, builds CSS effect filters, and duplicates/deletes scenes', () => {
  const layer = { id: 'x', motion: { keyframes: [{ frame: 5, x: 10 }, { frame: 30, x: 90 }] } };
  assert.equal(moveKeyframe(layer, 5, 18, 60), true);
  assert.deepEqual(layer.motion.keyframes.map(k => k.frame), [18, 30]);
  assert.equal(moveKeyframe(layer, 18, 30, 60), true);
  assert.equal(layer.motion.keyframes.length, 1);

  assert.equal(buildCanvasFilterFromEffects([{ id: 'blur', enabled: true, params: { radiusPx: 4 } }, { id: 'grayscale', enabled: false }]), 'blur(4px)');
  assert.ok(EFFECT_PRESETS.filter(p => p.stage === 'glsl-finishing').length === 5);
  assert.deepEqual([...FINISHING_PRESET_IDS], ['glass', 'liquid', 'bloom', 'grain', 'chromatic-aberration']);
  assert.ok(TEXT_SPLIT_MODES.includes('chars') && CLONER_MODES.includes('radial'));
  assert.match(buildCanvasFilterFromEffects([{ id: 'glass', enabled: true, params: { intensity: 1 } }]), /blur\(4px\)/);

  const doc = { project: { totalDurationFrames: 120 }, scenes: [makeScene()] };
  const idx = duplicateScene(doc, 0);
  assert.equal(idx, 1);
  assert.equal(doc.scenes.length, 2);
  assert.equal(doc.project.totalDurationFrames, 240);
  assert.equal(deleteScene(doc, 1), 0);
  assert.equal(recalcProjectDuration(doc), 120);
  assert.equal(deleteScene(doc, 0), -1, 'must keep at least 1 scene');
});
