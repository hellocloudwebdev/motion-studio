import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAdapterRegistry } from './index.mjs';
import { CONTRACT_SCHEMA_VERSION } from '../../adapter-sdk/src/index.mjs';
import { createExamplePulseAdapter } from '../../adapter-sdk/examples/example-adapter.mjs';
import { routeScenes } from '../../core/src/route-scenes.mjs';

test('adapter-registry registers built-ins, toggles across 3 scopes, persists, and drives routeScenes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-adapter-reg-'));
  try {
    const reg = createAdapterRegistry({ configDir: dir, platform: 'win32' });
    assert.equal(reg.list().length, 7);
    assert.ok(reg.findByCapability('3d').some(a => a.id === 'motion.blender'));

    await reg.setEnabled('motion.blender', false, { scope: 'global' });
    assert.equal(reg.get('motion.blender').status, 'disabled');
    assert.ok(!reg.resolveAvailableEngines().includes('blender'));

    await reg.setEnabled('motion.blender', true, { scope: 'project', scopeId: 'p1' });
    assert.equal(reg.get('motion.blender', { projectId: 'p1' }).status, 'enabled');
    assert.equal(reg.get('motion.blender', { projectId: 'p1' }).enabledSource, 'project');

    await reg.setEnabled('motion.blender', false, { scope: 'thread', scopeId: 't1' });
    assert.equal(reg.get('motion.blender', { projectId: 'p1', threadId: 't1' }).status, 'disabled');
    assert.equal(reg.get('motion.blender', { projectId: 'p1', threadId: 't1' }).enabledSource, 'thread');

    const proj = {
      project: { canvas: { width: 1280, height: 720 }, frameRate: { numerator: 30, denominator: 1 } },
      scenes: [{ id: 's1', name: '3D', durationFrames: 30, layers: [{ id: 'cube', kind: '3d' }] }]
    };
    const blocked = routeScenes(proj, { availableEngines: reg.resolveAvailableEngines({ projectId: 'p1', threadId: 't1' }) });
    assert.equal(blocked.summary.blockedTasks, 1);

    const reloaded = createAdapterRegistry({ configDir: dir, platform: 'win32' });
    await reloaded.loadSettings();
    assert.equal(reloaded.get('motion.blender').enabled, false);
    assert.equal(reloaded.get('motion.blender', { projectId: 'p1' }).enabled, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('adapter-registry handles health checks, missing-dependency, incompatible platform, and custom discovery', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-adapter-disc-'));
  try {
    const reg = createAdapterRegistry({
      platform: 'linux',
      healthProbes: {
        'motion.ffmpeg': async () => ({ missingDependency: true, details: 'ffmpeg not on PATH' })
      }
    });
    const ffHealth = await reg.checkHealth('motion.ffmpeg');
    assert.equal(ffHealth.healthy, false);
    assert.equal(reg.get('motion.ffmpeg').status, 'missing-dependency');

    reg.register(createExamplePulseAdapter());
    assert.equal(reg.get('example.pulse').hasExecutableImpl, true);
    assert.equal((await reg.checkHealth('example.pulse')).healthy, true);

    const plugDir = path.join(dir, 'custom-plug');
    await mkdir(plugDir, { recursive: true });
    await writeFile(path.join(plugDir, 'manifest.json'), JSON.stringify({
      schemaVersion: CONTRACT_SCHEMA_VERSION,
      id: 'custom.maconly',
      name: 'Mac Only',
      description: 'Platform compatibility check',
      version: '1.0.0',
      category: 'asset',
      capabilities: ['mac-asset'],
      platforms: ['darwin']
    }));
    const disc = await reg.discoverFromDirectory(dir);
    assert.deepEqual(disc.discovered, ['custom.maconly']);
    assert.equal(disc.errors.length, 0);
    assert.equal(reg.get('custom.maconly').status, 'incompatible');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
