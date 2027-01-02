import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chatTurn, createSession, extractModelTokenLimits, fetchModelContextWindow, listProviderModels, loadSession } from './index.mjs';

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

test('extractModelTokenLimits, listProviderModels, and fetchModelContextWindow auto-detect context windows', async () => {
  assert.deepEqual(extractModelTokenLimits({ context_length: 128000, top_provider: { max_completion_tokens: 16384 } }), { contextWindow: 128000, maxOutputTokens: 16384 });
  assert.deepEqual(extractModelTokenLimits({ inputTokenLimit: 1048576, outputTokenLimit: 8192 }), { contextWindow: 1048576, maxOutputTokens: 8192 });
  assert.deepEqual(extractModelTokenLimits({ max_input_tokens: 200000, max_output_tokens: 8192 }), { contextWindow: 200000, maxOutputTokens: 8192 });
  assert.deepEqual(extractModelTokenLimits({ id: 'no-meta' }), { contextWindow: null, maxOutputTokens: null });

  const openRouterModels = await listProviderModels({
    provider: 'openrouter',
    apiKey: 'fake',
    fetchImpl: async () => new Response(JSON.stringify({
      data: [{ id: 'anthropic/claude-sonnet-4', context_length: 200000, top_provider: { max_completion_tokens: 64000 } }]
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  });
  assert.equal(openRouterModels.models[0].contextWindow, 200000);
  assert.equal(openRouterModels.models[0].maxOutputTokens, 64000);

  const ollamaCtx = await fetchModelContextWindow({
    provider: 'ollama',
    model: 'qwen2.5:7b',
    authMode: 'none',
    fetchImpl: async url => {
      assert.equal(url, 'http://127.0.0.1:11434/api/show');
      return new Response(JSON.stringify({ model_info: { 'qwen2.context_length': 32768 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(ollamaCtx.contextWindow, 32768);
  assert.equal(ollamaCtx.source, 'ollama:/api/show');

  const lmCtx = await fetchModelContextWindow({
    provider: 'lm-studio',
    model: 'llama-3.2',
    authMode: 'none',
    fetchImpl: async url => {
      assert.equal(url, 'http://127.0.0.1:1234/api/v0/models');
      return new Response(JSON.stringify({ data: [{ id: 'llama-3.2', loaded_context_length: 16384, max_context_length: 131072 }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(lmCtx.contextWindow, 16384);
  assert.equal(lmCtx.source, 'lm-studio:/api/v0/models');

  const unknown = await fetchModelContextWindow({
    provider: 'openai-compatible',
    baseUrl: 'https://example.test/v1',
    model: 'custom-m',
    apiKey: 'fake',
    fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: 'custom-m' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  });
  assert.equal(unknown.contextWindow, null);
  assert.equal(unknown.source, null);

  // HTTP 401 diagnostics & bearer fallback to apiKey
  await assert.rejects(() => listProviderModels({
    provider: 'custom',
    baseUrl: 'https://example.test/v1',
    authMode: 'auto',
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'Missing API key.' } }), { status: 401, headers: { 'content-type': 'application/json' } })
  }), /no credentials were sent/);

  let seenAuth = null;
  const bearerFromKey = await listProviderModels({
    provider: 'custom',
    baseUrl: 'https://example.test/v1/tts',
    authMode: 'bearer',
    apiKey: 'secret-value-123',
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://example.test/v1/models');
      seenAuth = init.headers.Authorization;
      return new Response(JSON.stringify({ data: [{ id: 'voice-1' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(seenAuth, 'Bearer secret-value-123');
  assert.equal(bearerFromKey.models[0].id, 'voice-1');

  await assert.rejects(() => listProviderModels({
    provider: 'custom',
    baseUrl: 'https://example.test/v1',
    apiKey: 'secret-value-123',
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'Bad key secret-value-123' } }), { status: 401, headers: { 'content-type': 'application/json' } })
  }), err => {
    assert.match(err.message, /\[REDACTED\]/);
    assert.doesNotMatch(err.message, /secret-value-123/);
    return true;
  });
});
