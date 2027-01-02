import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLocalModelLifecycle,
  registerActiveLocalModelRun,
  unregisterActiveLocalModelRun
} from './local-model-lifecycle.mjs';

test('local model lifecycle never auto-starts and supports status, start, and immediate stop/unload', async () => {
  const calls = [];
  const lifecycle = createLocalModelLifecycle({
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/api/ps')) {
        return new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b', size: 4_000_000_000 }] }), { status: 200 });
      }
      if (url.endsWith('/api/generate')) {
        return new Response(JSON.stringify({ done: true }), { status: 200 });
      }
      if (url.endsWith('/api/v0/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'local-llm', state: 'loaded' }] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }
  });

  const ctrl = new AbortController();
  registerActiveLocalModelRun('kokoro-local', ctrl);
  const st = await lifecycle.status();
  assert.equal(st.autoStartOnBoot, false);
  assert.equal(st.kokoroLocal.activeRuns, 1);
  assert.equal(st.ollama.runningModels[0].name, 'qwen2.5:7b');
  assert.equal(st.lmStudio.loadedModels[0].id, 'local-llm');

  const started = await lifecycle.start({ target: 'ollama', model: 'qwen2.5:7b' });
  assert.equal(started.ok, true);
  assert.equal(started.state, 'loaded');

  const stopped = await lifecycle.stop({ target: 'all' });
  assert.equal(stopped.ok, true);
  assert.equal(ctrl.signal.aborted, true);
  assert.ok(calls.some(c => c.url.endsWith('/api/generate') && c.body?.keep_alive === 0 && c.body?.model === 'qwen2.5:7b'));

  unregisterActiveLocalModelRun('kokoro-local', ctrl);
  const after = await lifecycle.status({ target: 'kokoro-local' });
  assert.equal(after.kokoroLocal.running, false);

  await assert.rejects(() => lifecycle.start({ target: 'ollama', model: 'x', ollamaUrl: 'https://evil.example.com' }), /loopback HTTP/);
});
