import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateProject } from '../../core/src/index.mjs';
import { createMotionStudioTools } from './tool-registry.mjs';

function validProject(id, revision = 1) {
  return {
    schemaVersion: '1.0.0',
    project: {
      id,
      name: 'Harness Save Fixture',
      objective: 'Verify save_project safety.',
      canvas: { width: 640, height: 360 },
      frameRate: { numerator: 30, denominator: 1 },
      totalDurationFrames: 60,
      colorSpace: 'sRGB',
      revision
    },
    creative: { concept: 'Concept', audience: 'Audience', message: 'Message' },
    brand: { name: 'Test', colors: { primary: '#38bdf8' }, fonts: { heading: 'Inter', body: 'Inter' } },
    assets: [],
    scenes: [{
      id: 'scene-01',
      name: 'Scene One',
      intent: 'Test intent',
      startFrame: 0,
      durationFrames: 60,
      layers: [{
        id: 'layer-01',
        kind: 'text',
        content: { text: 'Hello' },
        typography: { family: 'Inter', sizePx: 48 },
        startFrame: 0,
        durationFrames: 60
      }]
    }],
    delivery: {
      primaryTargetId: 'master',
      targets: [{ id: 'master', format: 'mp4', width: 640, height: 360, frameRate: { numerator: 30, denominator: 1 } }]
    },
    qa: { defects: [], repairHistory: [], approvals: [] }
  };
}

test('save_project creates, bumps revisions atomically, and enforces compare-and-swap', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ms-tools-save-'));
  try {
    const tool = createMotionStudioTools({ projectsRoot: root }).find(t => t.name === 'save_project');
    assert.ok(tool, 'save_project tool must be registered');
    const readDisk = async id => JSON.parse(await readFile(path.join(root, id, 'project.json'), 'utf8'));

    const first = validProject('harness-demo', 1);
    assert.equal(validateProject(first).valid, true);
    const created = await tool.execute({ projectId: 'harness-demo', project: first });
    assert.equal(created.saved, true);
    assert.equal(created.revision, 1);
    assert.equal(first.project.revision, 1, 'input project object must not be mutated');
    assert.deepEqual(await readdir(path.join(root, 'harness-demo')), ['project.json'], 'atomic save leaves no temp files');

    const second = await tool.execute({ projectId: 'harness-demo', project: validProject('harness-demo', 1) });
    assert.equal(second.saved, true);
    assert.equal(second.revision, 2, 'sequential saves bump revision even when caller input is stale');
    assert.equal((await readDisk('harness-demo')).project.revision, 2);

    const conflict = await tool.execute({ projectId: 'harness-demo', project: validProject('harness-demo', 2), expectedRevision: 1 });
    assert.equal(conflict.saved, false);
    assert.equal(conflict.conflict, true);
    assert.equal(conflict.currentRevision, 2);
    assert.equal((await readDisk('harness-demo')).project.revision, 2, 'conflicting save must not touch disk');

    const casOk = await tool.execute({ projectId: 'harness-demo', project: validProject('harness-demo', 2), expectedRevision: 2 });
    assert.equal(casOk.saved, true);
    assert.equal(casOk.revision, 3);

    const invalid = validProject('harness-demo', 3);
    invalid.scenes = [];
    const refused = await tool.execute({ projectId: 'harness-demo', project: invalid, expectedRevision: 3 });
    assert.equal(refused.saved, false);
    assert.equal(refused.validation.valid, false);
    assert.equal((await readDisk('harness-demo')).project.revision, 3, 'invalid project must not touch disk');

    const mismatch = await tool.execute({ projectId: 'harness-demo', project: validProject('other-id', 3), expectedRevision: 3 });
    assert.equal(mismatch.saved, false);
    assert.match(mismatch.error, /must match projectId/);

    const badExpected = await tool.execute({ projectId: 'harness-demo', project: validProject('harness-demo', 3), expectedRevision: -1 });
    assert.equal(badExpected.saved, false);

    // New project: expectedRevision only matches when nothing exists on disk yet.
    const missingConflict = await tool.execute({ projectId: 'brand-new', project: validProject('brand-new', 1), expectedRevision: 1 });
    assert.equal(missingConflict.saved, false);
    assert.equal(missingConflict.conflict, true);
    const createdWithZero = await tool.execute({ projectId: 'brand-new', project: validProject('brand-new', 1), expectedRevision: 0 });
    assert.equal(createdWithZero.saved, true);
    assert.equal(createdWithZero.revision, 1);

    // Corrupt on-disk state is replaced atomically by a validated write.
    await writeFile(path.join(root, 'brand-new', 'project.json'), '{ not json', 'utf8');
    const repaired = await tool.execute({ projectId: 'brand-new', project: validProject('brand-new', 5) });
    assert.equal(repaired.saved, true);
    assert.equal(repaired.revision, 5);
    const leftovers = (await readdir(path.join(root, 'brand-new'))).filter(name => name.includes('.tmp-'));
    assert.deepEqual(leftovers, [], 'atomic writes must not leave temp files behind');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
