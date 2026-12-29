import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPatchProposalStore, createProposeIrPatchTool } from './patch-proposals.mjs';

function makeProject() {
  return {
    schemaVersion: '1.0.0',
    project: {
      id: 'prop-demo',
      name: 'Proposal Demo',
      objective: 'Test proposals',
      frameRate: { numerator: 30, denominator: 1 },
      canvas: { width: 1920, height: 1080 },
      totalDurationFrames: 120,
      revision: 1
    },
    creative: { concept: 'c', audience: 'a', message: 'm' },
    assets: [],
    scenes: [{
      id: 's1', name: 'One', intent: 'Hook', durationFrames: 120,
      layers: [{
        id: 'headline', kind: 'text',
        transform: { x: 100, y: 100, width: 800, height: 120 },
        typography: { family: 'Arial', sizePx: 48 },
        content: { text: 'Hello' }
      }]
    }],
    delivery: { targets: [{ id: 'hd', width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 } }] }
  };
}

test('patch proposals support create/diff, validation rejection, apply, CAS conflict, revert, and reject', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-proposals-'));
  const projectsRoot = path.join(dir, 'projects');
  const configDir = path.join(dir, 'cfg');
  const projectFile = path.join(projectsRoot, 'prop-demo', 'project.json');
  try {
    await mkdir(path.dirname(projectFile), { recursive: true });
    await writeFile(projectFile, JSON.stringify(makeProject(), null, 2) + '\n', 'utf8');

    const store = createPatchProposalStore({ configDir, projectsRoot });
    const tool = createProposeIrPatchTool({ proposalStore: store });
    const toolRes = await tool.execute({
      projectId: 'prop-demo',
      summary: 'Enlarge headline',
      rationale: 'Improve hierarchy',
      ops: [{ type: 'set_typography', target: { sceneId: 's1', layerId: 'headline' }, value: { sizePx: 72 } }]
    });
    assert.equal(toolRes.proposed, true);
    assert.equal(toolRes.diffs[0].before.sizePx, 48);
    assert.equal(toolRes.diffs[0].after.sizePx, 72);

    // Reject invalid ops cleanly
    await assert.rejects(() => store.create({
      projectId: 'prop-demo', summary: 'Bad op', ops: [{ type: 'delete_everything', target: {}, value: {} }]
    }), /validation/);

    // Apply writes new revision + backup
    const applied = await store.apply({ projectId: 'prop-demo', proposalId: toolRes.proposalId });
    assert.equal(applied.ok, true);
    assert.equal(applied.revision, 2);
    const onDisk = JSON.parse(await readFile(projectFile, 'utf8'));
    assert.equal(onDisk.scenes[0].layers[0].typography.sizePx, 72);

    // Second proposal created on r1 would conflict; simulate stale conflict on revert first
    const second = await store.create({
      projectId: 'prop-demo', summary: 'Move headline',
      ops: [{ type: 'set_transform', target: { sceneId: 's1', layerId: 'headline' }, value: { x: 200 } }]
    });
    const rej = await store.reject({ projectId: 'prop-demo', proposalId: second.id, reason: 'Not needed' });
    assert.equal(rej.proposal.status, 'rejected');

    // Revert restores r1 sizePx=48 cleanly as r3
    const rev = await store.revert({ projectId: 'prop-demo', proposalId: toolRes.proposalId });
    assert.equal(rev.ok, true);
    assert.equal(rev.revision, 3);
    const restored = JSON.parse(await readFile(projectFile, 'utf8'));
    assert.equal(restored.scenes[0].layers[0].typography.sizePx, 48);

    // CAS mismatch refuses stale apply without overwriting disk
    const stale = await store.create({
      projectId: 'prop-demo', summary: 'Shift Y',
      ops: [{ type: 'set_transform', target: { sceneId: 's1', layerId: 'headline' }, value: { y: 150 } }]
    });
    restored.project.name = 'Manual edit';
    await writeFile(projectFile, JSON.stringify(restored, null, 2) + '\n', 'utf8');
    const conflict = await store.apply({ projectId: 'prop-demo', proposalId: stale.id });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.conflict, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
