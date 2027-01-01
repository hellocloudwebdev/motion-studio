import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_AGENT_PROFILES, createAgentProfileStore } from './agent-profiles.mjs';

test('agent-profile store exposes 11 built-ins (incl. 4 voice/audio), persists custom profiles, overrides & resets built-ins', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-profiles-'));
  try {
    const store = createAgentProfileStore({ configDir: dir });
    const initial = await store.list();
    assert.equal(initial.length, BUILTIN_AGENT_PROFILES.length);
    assert.equal(initial.length, 11);
    for (const id of ['voice-director', 'voice-casting', 'narration', 'audio-qa']) {
      assert.ok(initial.some(p => p.id === id), `Expected built-in profile "${id}"`);
    }

    const created = await store.save({
      id: 'social-shorts',
      name: 'Social Shorts Director',
      description: 'Vertical 9:16 hooks.',
      defaultMode: 'build',
      preferredSkills: ['hyperframes-gsap', 'typography-system'],
      capabilities: ['2d-motion', 'captions', 'not-a-cap'],
      instructions: 'Always design for 1080x1920 safe areas.'
    });
    assert.equal(created.builtin, false);
    assert.deepEqual(created.capabilities, ['2d-motion', 'captions']);

    const overridden = await store.save({ id: 'motion-director', instructions: 'Custom director note.' });
    assert.equal(overridden.builtin, true);
    assert.equal(overridden.customized, true);

    const reloaded = createAgentProfileStore({ configDir: dir });
    assert.equal((await reloaded.get('social-shorts')).name, 'Social Shorts Director');
    assert.equal((await reloaded.get('motion-director')).instructions, 'Custom director note.');

    const reset = await reloaded.remove('motion-director');
    assert.equal(reset.reset, true);
    assert.notEqual((await reloaded.get('motion-director')).instructions, 'Custom director note.');

    await reloaded.remove('social-shorts');
    assert.equal(await reloaded.get('social-shorts'), null);
    await assert.rejects(() => store.save({ id: 'BAD ID', name: 'X' }), /Profile id/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
