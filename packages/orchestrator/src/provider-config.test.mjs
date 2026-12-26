import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  PROVIDER_SLOTS,
  deleteProviderSecret,
  getProviderSummary,
  normalizeSlotPatch,
  resolveProviderSlotRuntime,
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
