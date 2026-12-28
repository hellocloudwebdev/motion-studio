import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSkill, deleteSkill, getSkill, listSkills, updateSkill } from './skills-manager.mjs';

test('skills-manager supports create, list, get, update, delete, and rejects unsafe ids', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-skills-'));
  try {
    assert.deepEqual(await listSkills({ skillsRoot: dir }), []);
    await assert.rejects(() => createSkill({ id: '../evil', body: 'no' }, { skillsRoot: dir }), /Skill ID/);
    await assert.rejects(() => createSkill({ id: 'Bad_ID', body: 'no' }, { skillsRoot: dir }), /Skill ID/);

    const created = await createSkill({
      id: 'kinetic-type', name: 'Kinetic Type', description: 'Timing rules for kinetic captions.', body: '# Rules\nKeep motion crisp.'
    }, { skillsRoot: dir });
    assert.equal(created.id, 'kinetic-type');
    assert.equal(created.name, 'Kinetic Type');
    assert.match(created.body, /Keep motion crisp/);

    await assert.rejects(
      () => createSkill({ id: 'kinetic-type', name: 'Dup', body: 'x' }, { skillsRoot: dir }),
      err => err.status === 409
    );

    const listed = await listSkills({ skillsRoot: dir });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].description, 'Timing rules for kinetic captions.');

    const updated = await updateSkill('kinetic-type', { description: 'Updated timing rules.', body: '# Updated\nUse easing.' }, { skillsRoot: dir });
    assert.equal(updated.name, 'Kinetic Type');
    assert.equal(updated.description, 'Updated timing rules.');
    assert.match(updated.body, /Use easing/);

    const loaded = await getSkill('kinetic-type', { skillsRoot: dir });
    assert.equal(loaded.id, 'kinetic-type');

    await deleteSkill('kinetic-type', { skillsRoot: dir });
    assert.deepEqual(await listSkills({ skillsRoot: dir }), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
