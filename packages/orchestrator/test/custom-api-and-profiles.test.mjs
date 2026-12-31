import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  getProviderSummary,
  normalizeSlotPatch,
  resolveProviderSlotRuntime,
  saveProviderEntry
} from '../src/provider-config.mjs';

test('LLM provider profiles support Gemini, customHeaders masking, temperature/maxTokens, and reject forbidden headers', async () => {
  assert.throws(() => normalizeSlotPatch('llm', { customHeaders: { Host: 'evil.test' } }), /cannot be overridden/);
  assert.throws(() => normalizeSlotPatch('llm', { customHeaders: { 'X-Bad': 'a\r\nb' } }), /Invalid value/);
  assert.throws(() => normalizeSlotPatch('llm', { temperature: 5 }), /between 0 and 2/);
  assert.throws(() => normalizeSlotPatch('llm', { maxTokens: 10 }), /between 64 and 65536/);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-prov-custom-'));
  try {
    await saveProviderEntry('llm', {
      id: 'gemini-main',
      label: 'Gemini 2.5',
      provider: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-2.5-flash',
      apiKey: 'fake-gemini-key',
      customHeaders: { 'X-App-Name': 'MotionStudio', 'X-Gateway-Token': 'super-secret-val' },
      temperature: 0.4,
      maxTokens: 8192,
      activate: true
    }, { configDir: dir, env: {} });

    const summary = await getProviderSummary({ configDir: dir, env: {} });
    const entry = summary.slots.find(s => s.id === 'llm').entries.find(e => e.id === 'gemini-main');
    assert.equal(entry.provider, 'gemini');
    assert.equal(entry.temperature, 0.4);
    assert.equal(entry.maxTokens, 8192);
    assert.equal(entry.customHeaders['X-App-Name'], 'MotionStudio');
    assert.equal(entry.customHeaders['X-Gateway-Token'], '••••••••');
    assert.ok(!JSON.stringify(summary).includes('super-secret-val'), 'summary must never leak secret custom headers');

    const runtime = await resolveProviderSlotRuntime('llm', { configDir: dir, env: {}, entryId: 'gemini-main' });
    assert.equal(runtime.customHeaders['X-Gateway-Token'], 'super-secret-val');
    assert.equal(runtime.apiKey, 'fake-gemini-key');

    // Updating an unrelated header while leaving secret masked preserves the real stored secret!
    await saveProviderEntry('llm', {
      id: 'gemini-main',
      customHeaders: { 'X-App-Name': 'RenamedStudio', 'X-Gateway-Token': '••••••••' }
    }, { configDir: dir, env: {} });
    const afterUpdate = await resolveProviderSlotRuntime('llm', { configDir: dir, env: {}, entryId: 'gemini-main' });
    assert.equal(afterUpdate.customHeaders['X-App-Name'], 'RenamedStudio');
    assert.equal(afterUpdate.customHeaders['X-Gateway-Token'], 'super-secret-val');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
