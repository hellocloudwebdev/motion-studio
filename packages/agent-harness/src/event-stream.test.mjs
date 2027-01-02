import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRunEventBuffer, redactEventPayload } from './event-stream.mjs';
import { runAgentTurn } from './harness.mjs';
import { createSession } from './session-store.mjs';

test('createRunEventBuffer assigns monotonic seq, redacts secrets, and replays by seq or eventId', () => {
  const buf = createRunEventBuffer({ maxEvents: 100 });
  const e1 = buf.append({ type: 'turn_ack', apiKey: 'sk-1234567890abcdef1234567890', note: 'Bearer supersecretvalue' }, { runId: 'r1', sessionId: 's1' });
  const e2 = buf.append({ type: 'text_delta', delta: 'Hello' }, { runId: 'r1', sessionId: 's1' });
  const e3 = buf.append({ type: 'tool_result', ok: false, result: 'fail' }, { runId: 'r1', sessionId: 's1' });

  assert.equal(e1.schemaVersion, '1.0.0');
  assert.equal(e1.event, 'run.started');
  assert.equal(e1.apiKey, '[redacted]');
  assert.equal(e1.note, 'Bearer [redacted]');
  assert.deepEqual([e1.seq, e2.seq, e3.seq], [1, 2, 3]);
  assert.equal(e2.event, 'assistant.message.delta');
  assert.equal(e3.event, 'tool.failed');

  assert.deepEqual(buf.replaySince(1).events.map(e => e.seq), [2, 3]);
  assert.deepEqual(buf.replaySince(e2.eventId).events.map(e => e.seq), [3]);
  assert.equal(redactEventPayload({ authorization: 'Bearer abcdef123456', token: 'ghp_1234567890abcdefghij' }).authorization, '[redacted]');
  assert.equal(redactEventPayload({ nested: 'mst_abcdef0123456789' }).nested, '[redacted]');
});

test('runAgentTurn forwards customHeaders, temperature, maxTokens, timeoutMs on primary and overflow retry and hides raw reasoning', async () => {
  const sessionsDir = await mkdtemp(path.join(os.tmpdir(), 'ms-p1-harness-'));
  try {
    const sess = await createSession({ mode: 'build', permissionMode: 'ask', sessionsDir });
    const calls = [];
    const emitted = [];
    let attempt = 0;
    const res = await runAgentTurn({
      session: sess,
      userMessage: 'Test config forwarding',
      sessionsDir,
      llmConfig: {
        provider: 'custom',
        baseUrl: 'https://custom.example.com/v1',
        model: 'fast-model',
        apiKey: 'dummy',
        customHeaders: { 'X-Tenant': 'acme' },
        temperature: 0.4,
        maxTokens: 1024,
        timeoutMs: 45_000,
        stream: true
      },
      onEvent: e => emitted.push(e),
      chatImpl: async args => {
        calls.push(args);
        attempt += 1;
        args.onEvent?.({ type: 'reasoning_delta', delta: 'SECRET PRIVATE SCRATCHPAD' });
        args.onEvent?.({ type: 'reasoning_delta', delta: ' MORE PRIVATE THOUGHTS' });
        if (attempt === 1) {
          const err = new Error('context_length_exceeded');
          err.httpStatus = 413;
          throw err;
        }
        return { provider: 'custom', model: 'fast-model', text: 'OK', reasoning: 'SECRET PRIVATE SCRATCHPAD', toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
      }
    });
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.deepEqual(c.customHeaders, { 'X-Tenant': 'acme' });
      assert.equal(c.temperature, 0.4);
      assert.equal(c.maxTokens, 1024);
      assert.equal(c.timeoutMs, 45_000);
    }
    assert.equal(res.assistantMessage.reasoning, undefined, 'raw reasoning must not persist by default');
    assert.ok(!emitted.some(e => e.type === 'reasoning_delta'));
    assert.equal(emitted.filter(e => e.type === 'assistant.reasoning.status').length, 1);
    assert.ok(!JSON.stringify(emitted).includes('SECRET PRIVATE SCRATCHPAD'));
  } finally {
    await rm(sessionsDir, { recursive: true, force: true });
  }
});
