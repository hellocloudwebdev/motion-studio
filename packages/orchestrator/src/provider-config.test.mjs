import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  PROVIDER_SLOTS,
  activateProviderEntry,
  deleteProviderEntry,
  deleteProviderSecret,
  getProviderSummary,
  normalizeSlotPatch,
  resolveProviderSlotRuntime,
  saveProviderEntry,
  saveProviderSettings,
  validateProviderUrl
} from './provider-config.mjs';
import { createSecretStore } from './secret-store.mjs';

test('validateProviderUrl enforces HTTPS or loopback and blocks metadata SSRF', () => {
  assert.equal(validateProviderUrl('https://proxy.example.com/v1/'), 'https://proxy.example.com/v1');
  assert.equal(validateProviderUrl('http://127.0.0.1:8080/api'), 'http://127.0.0.1:8080/api');
  assert.equal(validateProviderUrl('http://localhost:9000/mcp'), 'http://localhost:9000/mcp');
  assert.equal(validateProviderUrl('', { allowEmpty: true }), '');
  assert.throws(() => validateProviderUrl('http://remote.example.com'), /must use https:\/\//);
  assert.throws(() => validateProviderUrl('https://user:pass@proxy.example.com'), /embedded credentials/);
  assert.throws(() => validateProviderUrl('https://proxy.example.com?key=abc'), /query strings or fragments/);
  assert.throws(() => validateProviderUrl('http://169.254.169.254/latest/meta-data'), /metadata/);
  assert.throws(() => validateProviderUrl('https://metadata.google.internal/computeMetadata'), /metadata/);
});

test('normalizeSlotPatch validates all 7 slots and refuses authMode none on default public hosts', () => {
  assert.deepEqual(
    PROVIDER_SLOTS.map(s => s.id),
    ['llm', 'image-gen', 'image-search', 'video-gen', 'video-search', 'audio', 'web-search']
  );
  assert.throws(() => normalizeSlotPatch('audio', { authMode: 'none' }), /not allowed against default public host/);
  assert.equal(normalizeSlotPatch('audio', { baseUrl: 'http://127.0.0.1:8080', authMode: 'none' }).authMode, 'none');
  assert.throws(() => normalizeSlotPatch('image-search', { provider: 'bogus' }), /Invalid provider/);
  assert.throws(() => normalizeSlotPatch('audio', { transport: 'ftp' }), /api" or "mcp/);
  assert.throws(() => normalizeSlotPatch('audio', { mcpTool: 'bad tool!' }), /mcpTool name is invalid/);
});

test('audio slot defaults Fish Audio to https://api.fish.audio/mcp while custom profiles switch freely between mcp and api', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-provider-audio-mcp-'));
  try {
    const store = createSecretStore({ platform: 'win32', vaultDir: dir, preferVault: true, env: {} });
    const summary = await getProviderSummary({ configDir: dir, env: {}, secretStore: store });
    const audio = summary.slots.find(s => s.id === 'audio');
    assert.equal(audio.defaultTransport, 'mcp');
    assert.equal(audio.defaultMcpUrl, 'https://api.fish.audio/mcp');
    assert.equal(audio.transport, 'mcp');
    assert.equal(audio.mcpUrl, 'https://api.fish.audio/mcp');

    await saveProviderEntry('audio', {
      id: 'custom-api', label: 'Custom REST', provider: 'custom', transport: 'api', baseUrl: 'https://tts.example.com'
    }, { configDir: dir, env: {}, secretStore: store });
    const customApi = await resolveProviderSlotRuntime('audio', { configDir: dir, env: {}, secretStore: store, entryId: 'custom-api' });
    assert.equal(customApi.transport, 'api');
    assert.equal(customApi.mcpUrl, '');

    await saveProviderEntry('audio', {
      id: 'custom-mcp', label: 'Custom MCP', provider: 'custom', transport: 'mcp', mcpUrl: 'https://tts-mcp.example.com/mcp', mcpTool: 'synthesize'
    }, { configDir: dir, env: {}, secretStore: store });
    const customMcp = await resolveProviderSlotRuntime('audio', { configDir: dir, env: {}, secretStore: store, entryId: 'custom-mcp' });
    assert.equal(customMcp.transport, 'mcp');
    assert.equal(customMcp.mcpUrl, 'https://tts-mcp.example.com/mcp');
    assert.equal(customMcp.mcpTool, 'synthesize');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('saveProviderSettings keeps secrets out of providers.json and summaries while resolving at runtime', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-provider-cfg-'));
  try {
    const store = createSecretStore({ platform: 'win32', vaultDir: dir, preferVault: true, env: {} });
    const saved = await saveProviderSettings({
      slots: {
        audio: {
          provider: 'custom',
          transport: 'mcp',
          baseUrl: 'https://audio-proxy.example.com',
          mcpUrl: 'https://audio-mcp.example.com/mcp',
          mcpTool: 'synth_voice',
          authMode: 'bearer',
          voiceId: 'voice-custom-1',
          apiKey: 'secret-fish-key-never-echoed',
          authToken: 'secret-bearer-token-never-echoed'
        },
        'video-search': {
          provider: 'custom',
          enabled: true,
          baseUrl: 'https://stock.example.com/videos',
          apiKey: 'secret-stock-key'
        }
      }
    }, { configDir: dir, env: {}, secretStore: store });

    const serializedSummary = JSON.stringify(saved);
    assert.ok(!serializedSummary.includes('secret-fish-key-never-echoed'));
    assert.ok(!serializedSummary.includes('secret-bearer-token-never-echoed'));
    assert.ok(!serializedSummary.includes('secret-stock-key'));

    const diskJson = await readFile(path.join(dir, 'providers.json'), 'utf8');
    assert.ok(!diskJson.includes('secret-fish-key-never-echoed'));
    assert.ok(!diskJson.includes('secret-bearer-token-never-echoed'));
    assert.ok(!diskJson.includes('secret-stock-key'));

    const audioSummary = saved.slots.find(s => s.id === 'audio');
    assert.equal(audioSummary.provider, 'custom');
    assert.equal(audioSummary.transport, 'mcp');
    assert.equal(audioSummary.hasApiKey, true);
    assert.equal(audioSummary.hasAuthToken, true);
    assert.equal(audioSummary.apiKeySource, 'encrypted-vault');

    const runtime = await resolveProviderSlotRuntime('audio', { configDir: dir, env: {}, secretStore: store });
    assert.equal(runtime.apiKey, 'secret-fish-key-never-echoed');
    assert.equal(runtime.authToken, 'secret-bearer-token-never-echoed');
    assert.equal(runtime.mcpUrl, 'https://audio-mcp.example.com/mcp');

    const afterDelete = await deleteProviderSecret('audio', 'all', { configDir: dir, env: {}, secretStore: store });
    const audioAfter = afterDelete.slots.find(s => s.id === 'audio');
    assert.equal(audioAfter.hasApiKey, false);
    assert.equal(audioAfter.hasAuthToken, false);
    const fresh = await getProviderSummary({ configDir: dir, env: {}, secretStore: store });
    assert.equal(fresh.slots.find(s => s.id === 'video-search').enabled, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('custom llm provider prefers saved vault secret over env and never inherits env.OPENROUTER_API_KEY', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-provider-llm-'));
  try {
    const store = createSecretStore({ platform: 'win32', vaultDir: dir, preferVault: true, env: {} });
    const env = { OPENROUTER_API_KEY: 'sk-or-env-should-not-leak-to-custom' };

    await saveProviderSettings({
      slots: { llm: { provider: 'custom', baseUrl: 'https://custom.example.com/v1', model: 'my-model' } }
    }, { configDir: dir, env, secretStore: store });

    const withoutVault = await resolveProviderSlotRuntime('llm', { configDir: dir, env, secretStore: store });
    assert.equal(withoutVault.apiKey, undefined);

    await saveProviderSettings({
      slots: { llm: { provider: 'custom', baseUrl: 'https://custom.example.com/v1', model: 'my-model', apiKey: 'sk-custom-saved-in-vault' } }
    }, { configDir: dir, env, secretStore: store });

    const withVault = await resolveProviderSlotRuntime('llm', { configDir: dir, env, secretStore: store });
    assert.equal(withVault.apiKey, 'sk-custom-saved-in-vault');
    const summary = (await getProviderSummary({ configDir: dir, env, secretStore: store })).slots.find(s => s.id === 'llm');
    assert.equal(summary.apiKeySource, 'encrypted-vault');
    assert.equal(summary.apiKeySecretName, 'LLM_CUSTOM_API_KEY');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('multi-provider profiles isolate secrets across llm, image-gen, and video-gen and migrate legacy providers.json', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-provider-multi-'));
  try {
    const store = createSecretStore({ platform: 'win32', vaultDir: dir, preferVault: true, env: {} });
    const env = { OPENROUTER_API_KEY: 'sk-env-must-not-leak' };

    // Legacy v1.0 flat providers.json migrates transparently into entries[].
    await writeFile(path.join(dir, 'providers.json'), JSON.stringify({
      schemaVersion: '1.0',
      slots: {
        llm: { provider: 'custom', baseUrl: 'https://primary.example.com/v1', model: 'primary-model' }
      }
    }), 'utf8');
    await store.setSecret('LLM_CUSTOM_API_KEY', 'sk-primary-legacy');

    const migrated = (await getProviderSummary({ configDir: dir, env, secretStore: store })).slots.find(s => s.id === 'llm');
    assert.equal(migrated.activeEntryId, 'default');
    assert.equal(migrated.entries.length, 1);
    assert.equal(migrated.hasApiKey, true);
    assert.equal((await resolveProviderSlotRuntime('llm', { configDir: dir, env, secretStore: store })).apiKey, 'sk-primary-legacy');

    // Add a second custom LLM profile with isolated secrets + activate: false.
    await saveProviderEntry('llm', {
      id: 'backup-llm',
      label: 'Backup LLM',
      provider: 'custom',
      baseUrl: 'https://backup.example.com/v1',
      model: 'backup-model',
      apiKey: 'sk-backup-isolated',
      activate: false
    }, { configDir: dir, env, secretStore: store });

    // Add a third local Ollama profile with authMode none (must succeed on loopback).
    await saveProviderEntry('llm', {
      id: 'local-ollama',
      label: 'Local Ollama',
      provider: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:14b',
      authMode: 'none',
      activate: false
    }, { configDir: dir, env, secretStore: store });

    // Multiple profiles for image-gen and video-gen as well.
    await saveProviderEntry('image-gen', {
      id: 'img-primary', label: 'OpenRouter Images', provider: 'openrouter', enabled: true,
      baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-flash-image', apiKey: 'sk-img-one', activate: true
    }, { configDir: dir, env, secretStore: store });
    await saveProviderEntry('image-gen', {
      id: 'img-custom', label: 'Custom Image Studio', provider: 'custom', enabled: true,
      baseUrl: 'https://images.example.com/v1', model: 'flux-pro', apiKey: 'sk-img-two', activate: false
    }, { configDir: dir, env, secretStore: store });
    await saveProviderEntry('video-gen', {
      id: 'vid-one', label: 'Local Gradient', provider: 'local-gradient', enabled: true, activate: true
    }, { configDir: dir, env, secretStore: store });
    await saveProviderEntry('video-gen', {
      id: 'vid-two', label: 'Custom Video API', provider: 'custom', enabled: true,
      baseUrl: 'https://video.example.com/v1', model: 'veo-custom', apiKey: 'sk-vid-two', activate: false
    }, { configDir: dir, env, secretStore: store });

    const summary = await getProviderSummary({ configDir: dir, env, secretStore: store });
    const serialized = JSON.stringify(summary);
    for (const secret of ['sk-primary-legacy', 'sk-backup-isolated', 'sk-img-one', 'sk-img-two', 'sk-vid-two', 'sk-env-must-not-leak']) {
      assert.equal(serialized.includes(secret), false, 'Summary must never echo secrets');
    }
    const disk = await readFile(path.join(dir, 'providers.json'), 'utf8');
    for (const secret of ['sk-primary-legacy', 'sk-backup-isolated', 'sk-img-one', 'sk-img-two', 'sk-vid-two']) {
      assert.equal(disk.includes(secret), false, 'providers.json must never store secrets');
    }

    assert.equal(summary.slots.find(s => s.id === 'llm').entries.length, 3);
    assert.equal(summary.slots.find(s => s.id === 'image-gen').entries.length, 2);
    assert.equal(summary.slots.find(s => s.id === 'video-gen').entries.length, 2);

    // Non-active custom profile gets ONLY its own isolated secret (never primary or env).
    const backupRt = await resolveProviderSlotRuntime('llm', { configDir: dir, env, secretStore: store, entryId: 'backup-llm' });
    assert.equal(backupRt.apiKey, 'sk-backup-isolated');
    const localRt = await resolveProviderSlotRuntime('llm', { configDir: dir, env, secretStore: store, entryId: 'local-ollama' });
    assert.equal(localRt.apiKey, undefined);

    // Activating switches top-level mirror cleanly.
    const activated = await activateProviderEntry('image-gen', 'img-custom', { configDir: dir, env, secretStore: store });
    const imgSlot = activated.slots.find(s => s.id === 'image-gen');
    assert.equal(imgSlot.activeEntryId, 'img-custom');
    assert.equal(imgSlot.model, 'flux-pro');
    assert.equal((await resolveProviderSlotRuntime('image-gen', { configDir: dir, env, secretStore: store })).apiKey, 'sk-img-two');

    // Deleting active entry promotes remaining entry and deletes only the deleted entry's secret.
    const afterDel = await deleteProviderEntry('image-gen', 'img-custom', { configDir: dir, env, secretStore: store });
    const imgAfter = afterDel.slots.find(s => s.id === 'image-gen');
    assert.equal(imgAfter.activeEntryId, 'img-primary');
    assert.equal(imgAfter.entries.length, 1);
    assert.equal((await resolveProviderSlotRuntime('image-gen', { configDir: dir, env, secretStore: store })).apiKey, 'sk-img-one');

    // Deleting the last entry resets slot cleanly.
    const afterLast = await deleteProviderEntry('image-gen', 'img-primary', { configDir: dir, env, secretStore: store });
    const imgReset = afterLast.slots.find(s => s.id === 'image-gen');
    assert.equal(imgReset.activeEntryId, 'default');
    assert.equal(imgReset.entries[0].persisted, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
