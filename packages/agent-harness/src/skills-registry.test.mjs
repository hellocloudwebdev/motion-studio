import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSkillsRegistry } from './skills-registry.mjs';
import { createSkill } from './skills-manager.mjs';
import { buildSystemPrompt } from './system-prompt.mjs';

test('skills-registry discovers all 12 repo skills (incl. Phase 10 blender) and marks opencode-desktop deprecated', async () => {
  const reg = createSkillsRegistry({ skillsRoot: path.resolve('skills') });
  const items = await reg.list();
  assert.equal(items.length, 12);
  assert.ok(items.some(s => s.id === 'blender' && s.adapterId === 'motion.blender'));
  assert.ok(items.every(s => s.valid), 'every shipped skill manifest should be valid');
  const legacy = items.find(s => s.id === 'opencode-desktop');
  assert.equal(legacy.deprecated, true);
  assert.equal(legacy.enabled, false);
});

test('skills-registry applies global < project < thread inheritance, persistence, and adapter gating', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-skill-cfg-'));
  try {
    const reg = createSkillsRegistry({ skillsRoot: path.resolve('skills'), configDir: cfg });
    await reg.setEnabled('typography-system', false, { scope: 'global' });
    assert.equal((await reg.list()).find(s => s.id === 'typography-system').enabled, false);

    await reg.setEnabled('typography-system', true, { scope: 'project', scopeId: 'p1' });
    await reg.setCustomInstructions('typography-system', 'Prefer Inter for headlines.', { scope: 'project', scopeId: 'p1' });
    assert.equal((await reg.list({ projectId: 'p1' })).find(s => s.id === 'typography-system').enabledSource, 'project');

    await reg.setEnabled('typography-system', false, { scope: 'thread', scopeId: 't1' });
    assert.equal((await reg.list({ projectId: 'p1', threadId: 't1' })).find(s => s.id === 'typography-system').enabled, false);

    const picked = await reg.selectSkillsForTask({
      task: 'Create kinetic typography with EffectCraft VFX',
      projectId: 'p1',
      enabledAdapters: ['motion.hyperframes']
    });
    assert.ok(picked.selected.some(s => s.id === 'typography-system'));
    assert.ok(picked.selected.find(s => s.id === 'typography-system').instructions.includes('Prefer Inter'));
    assert.ok(!picked.selected.some(s => s.id === 'effectcraft'), 'disabled adapter must block its dependent skill');
    assert.ok(picked.skipped.some(s => s.id === 'effectcraft' && s.reason === 'adapter-disabled:motion.effectcraft'));
    assert.equal(reg.getExecutionLog().length, 1);

    const reloaded = createSkillsRegistry({ skillsRoot: path.resolve('skills'), configDir: cfg });
    await reloaded.loadSettings();
    assert.equal((await reloaded.list({ projectId: 'p1' })).find(s => s.id === 'typography-system').customInstructions, 'Prefer Inter for headlines.');
  } finally {
    await rm(cfg, { recursive: true, force: true });
  }
});

test('skills-registry expands dependencies, enforces budgets, and injects into buildSystemPrompt', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-skill-pack-'));
  try {
    await createSkill({
      id: 'base-motion', name: 'Base', description: 'Base rules',
      content: '---\nname: "Base"\ndescription: "Base rules"\nversion: "1.0.0"\ntriggers: ["base"]\n---\n\nAlways keep timing integer-framed.\n'
    }, { skillsRoot: dir });
    await createSkill({
      id: 'fancy-title', name: 'Fancy', description: 'Title rules',
      content: '---\nname: "Fancy"\ndescription: "Title rules"\nversion: "1.0.0"\ntriggers: ["title"]\ndependencies: ["base-motion"]\n---\n\nUse crisp stagger.\n'
    }, { skillsRoot: dir });

    const reg = createSkillsRegistry({ skillsRoot: dir });
    const res = await reg.selectSkillsForTask({ task: 'Animate a title', maxSkills: 5, maxContextBytes: 5000 });
    assert.deepEqual(res.selected.map(s => s.id), ['base-motion', 'fancy-title']);
    assert.equal(res.selected[0].source, 'dependency');

    const prompt = buildSystemPrompt({ activeSkills: res.selected, skillNames: ['base-motion', 'fancy-title'], toolNames: ['read_project'] });
    assert.match(prompt, /ACTIVE SKILLS \(base-motion, fancy-title\)/);
    assert.match(prompt, /integer-framed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
