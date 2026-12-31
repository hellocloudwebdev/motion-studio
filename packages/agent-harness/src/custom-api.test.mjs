import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chatTurn, createSession, listProviderModels, loadSession } from './index.mjs';

test('session-store persists providerEntryId for distinguishing multiple custom API profiles', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-sess-entry-'));
  try {
    const s = await createSession({ provider: 'openai-compatible', providerEntryId: 'groq-fast', model: 'llama-3.3-70b', sessionsDir: dir });
    const loaded = await loadSession(s.id, { sessionsDir: dir });
    assert.equal(loaded.provider, 'openai-compatible');
    assert.equal(loaded.providerEntryId, 'groq-fast');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('llm-client forwards customHeaders, blocks Host override, and supports Gemini OpenAI-compat defaults', async () => {
  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body || '{}') });
    if (String(url).endsWith('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'gemini-2.5-flash' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const models = await listProviderModels({
    provider: 'gemini',
    apiKey: 'fake-key',
    customHeaders: { 'X-Trace-Id': 'abc-123', Host: 'evil.invalid' },
    fetchImpl: fakeFetch
  });
  assert.equal(models.models[0].id, 'gemini-2.5-flash');
  assert.equal(seen[0].headers['X-Trace-Id'], 'abc-123');
  assert.equal(seen[0].headers.Host, undefined);

  const reply = await chatTurn({
    provider: 'gemini',
    apiKey: 'fake-key',
    customHeaders: { 'X-Trace-Id': 'xyz-789', 'Content-Length': '9999' },
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: fakeFetch
  });
  assert.equal(reply.text, 'OK');
  assert.equal(seen[1].headers['X-Trace-Id'], 'xyz-789');
  assert.equal(seen[1].headers['Content-Length'], undefined);
  assert.match(seen[1].url, /generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions$/);
});
