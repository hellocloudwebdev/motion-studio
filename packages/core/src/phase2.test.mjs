import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { validateProject } from './validate-project.mjs';
import { CURRENT_IR_SCHEMA_VERSION, deserializeProject, migrateProject, serializeProject } from './document-migrations.mjs';
import { applyEasing, evaluateLayerAtFrame, evaluateSceneAtFrame } from './animation-evaluator.mjs';
import { createDocumentHistory } from './history-stack.mjs';

function sampleProject(overrides = {}) {
  return {
    schemaVersion: '1.0.0',
    project: {
      id: 'phase2-demo',
      name: 'Phase 2 Demo',
      objective: 'Verify extended IR',
      frameRate: { numerator: 30, denominator: 1 },
      canvas: { width: 1920, height: 1080 },
      totalDurationFrames: 120
    },
    creative: { concept: 'Test', audience: 'Devs', message: 'Works' },
    assets: [],
    scenes: [{
      id: 's1',
      name: 'Opening',
      intent: 'Hook',
      durationFrames: 120,
      markers: [{ id: 'm1', frame: 30, label: 'Beat 1', color: '#38bdf8' }],
      tracks: [{ id: 't-gfx', kind: 'graphics', name: 'Graphics', muted: false, locked: false, visible: true }],
      transition: { in: { type: 'fade', durationFrames: 15 }, out: { type: 'wipe', durationFrames: 15 } },
      extensions: { 'motion.blender': { samples: 32 } },
      layers: [
        { id: 'l-svg', kind: 'svg', trackId: 't-gfx', visible: true, locked: false, effects: [{ name: 'glow', enabled: true }] },
        { id: 'l-lottie', kind: 'lottie', extensions: { 'motion.lottie': { loop: true } } },
        { id: 'l-rive', kind: 'rive' }
      ]
    }],
    delivery: { targets: [{ id: 'hd', width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 } }] },
    ...overrides
  };
}

test('extended IR fields validate cleanly and reject malformed or reserved keys', () => {
  const valid = validateProject(sampleProject());
  assert.equal(valid.valid, true, JSON.stringify(valid.issues));

  const bad = validateProject(sampleProject({
    extensions: { scenes: { conflict: true } },
    markers: [{ id: 'pm', frame: 999, label: 'Out' }],
    scenes: [{
      id: 's1', name: 'Bad', intent: 'Bad', durationFrames: 60,
      markers: [{ id: 'm1', frame: 10, label: 'A' }, { id: 'm1', frame: 20, label: 'Dup' }],
      tracks: [{ id: 't1', kind: 'bogus', locked: 'yes' }],
      transition: { in: { type: 'fade', durationFrames: 90 } },
      layers: [{ id: 'fx', kind: 'shape', effects: [{}] }]
    }]
  }));
  assert.equal(bad.valid, false);
  const codes = new Set(bad.issues.map(i => i.code));
  assert.ok(codes.has('RESERVED_EXTENSION_NAMESPACE'));
  assert.ok(codes.has('MARKER_OUT_OF_RANGE'));
  assert.ok(codes.has('DUPLICATE_MARKER_ID'));
  assert.ok(codes.has('INVALID_TRACK_KIND'));
  assert.ok(codes.has('TRANSITION_EXCEEDS_SCENE'));
  assert.ok(codes.has('EFFECT_NAME_REQUIRED'));
});

test('all shipped templates remain valid Canonical Video IR documents', async () => {
  const findProjects = async dir => {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...await findProjects(full));
      else if (entry.name === 'project.json') out.push(full);
    }
    return out;
  };
  const files = await findProjects(path.resolve('templates'));
  assert.ok(files.length >= 5);
  for (const file of files) {
    const doc = JSON.parse(await readFile(file, 'utf8'));
    const res = validateProject(doc);
    assert.equal(res.valid, true, `${file}: ${JSON.stringify(res.issues)}`);
  }
});

test('migrateProject upgrades legacy 0.9.0 docs, preserves extensions, and round-trips serialization', () => {
  const legacy = {
    schemaVersion: '0.9.0',
    project: { id: 'legacy-1', name: 'Old', objective: 'Test', fps: 29.97, durationSeconds: 10, canvas: { width: 1280, height: 720 } },
    creative: { concept: 'c', audience: 'a', message: 'm' },
    scenes: [{ id: 's1', name: 'One', intent: 'i', durationSeconds: 10, layers: [{ id: 'l1', kind: 'shape' }] }],
    delivery: { targets: [{ width: 1280, height: 720, frameRate: { numerator: 30000, denominator: 1001 } }] },
    extensions: { 'motion.theatre': { sheetId: 'main' } }
  };
  const res = migrateProject(legacy);
  assert.equal(res.migrated, true);
  assert.equal(res.toVersion, CURRENT_IR_SCHEMA_VERSION);
  assert.deepEqual(res.project.project.frameRate, { numerator: 30000, denominator: 1001 });
  assert.equal(res.project.project.totalDurationFrames, 300);
  assert.equal(res.project.scenes[0].durationFrames, 300);
  assert.deepEqual(res.project.extensions, { 'motion.theatre': { sheetId: 'main' } });
  assert.equal(res.validation.valid, true, JSON.stringify(res.validation.issues));
  assert.equal(legacy.project.fps, 29.97, 'input must not be mutated');

  const rt = deserializeProject(serializeProject(res.project));
  assert.deepEqual(rt.project, res.project);
  assert.throws(() => migrateProject({ schemaVersion: '9.0.0' }), /downgrade/);
});

test('animation evaluator interpolates keyframes deterministically across easings and transitions', () => {
  const layer = {
    id: 'box', kind: 'shape', startFrame: 10, durationFrames: 50,
    transform: { x: 0, y: 0, width: 100, height: 100 },
    motion: {
      easing: 'linear',
      keyframes: [
        { frame: 0, x: 0, opacity: 0 },
        { frame: 20, x: 200, opacity: 1, easing: 'linear' }
      ]
    }
  };
  assert.equal(evaluateLayerAtFrame(layer, 5).active, false);
  assert.equal(evaluateLayerAtFrame(layer, 20).transform.x, 100);
  assert.equal(evaluateLayerAtFrame(layer, 20).transform.opacity, 0.5);
  assert.equal(evaluateLayerAtFrame(layer, 45).transform.x, 200);
  assert.ok(applyEasing('power3.out', 0.5) > 0.9);
  assert.ok(Math.abs(applyEasing('cubic-bezier(0.25, 0.1, 0.25, 1)', 0.5) - 0.8024) < 0.02);

  const scene = sampleProject().scenes[0];
  assert.equal(evaluateSceneAtFrame(scene, 5).transition.edge, 'in');
  assert.equal(evaluateSceneAtFrame(scene, 110).transition.edge, 'out');
});

test('createDocumentHistory handles push, undo, redo, branch discard, dirty flag, and maxEntries', () => {
  const base = sampleProject();
  const h = createDocumentHistory(base, { maxEntries: 3 });
  assert.equal(h.canUndo(), false);
  assert.equal(h.isDirty(), false);

  const e1 = structuredClone(base); e1.project.name = 'Edit 1';
  assert.equal(h.push(e1, { label: 'Rename 1' }).pushed, true);
  assert.equal(h.push(e1, { label: 'No-op' }).pushed, false);
  assert.equal(h.isDirty(), true);

  const e2 = structuredClone(base); e2.project.name = 'Edit 2';
  h.push(e2, { label: 'Rename 2' });
  const undone = h.undo();
  assert.equal(undone.document.project.name, 'Edit 1');
  assert.equal(h.canRedo(), true);

  const e3 = structuredClone(base); e3.project.name = 'Edit 3';
  h.push(e3, { label: 'Branch' });
  assert.equal(h.canRedo(), false);

  const e4 = structuredClone(base); e4.project.name = 'Edit 4';
  h.push(e4, { label: 'Trim' });
  assert.equal(h.summary().length, 3);
  h.markSaved();
  assert.equal(h.isDirty(), false);
});
