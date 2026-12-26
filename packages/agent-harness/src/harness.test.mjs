import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chatTurn } from './llm-client.mjs';
import { evaluateToolPermission } from './permissions.mjs';
import { compactSessionMessages, createSession, deleteSession, forkSession, listSessions, loadSession } from './session-store.mjs';
import { runAgentTurn } from './harness.mjs';

test('evaluateToolPermission enforces OpenCode-style plan vs build runtime boundaries', () => {
  assert.equal(evaluateToolPermission({ mode: 'plan', permissionMode: 'allow-workspace', toolName: 'read_project', risk: 'read' }).decision, 'allow');
  assert.equal(evaluateToolPermission({ mode: 'plan', permissionMode: 'allow-workspace', toolName: 'save_project', risk: 'write' }).decision, 'deny');
  assert.equal(evaluateToolPermission({ mode: 'build', permissionMode: 'ask', toolName: 'save_project', risk: 'write' }).decision, 'ask');
  assert.equal(evaluateToolPermission({ mode: 'build', permissionMode: 'allow-workspace', toolName: 'render_hyperframes', risk: 'render' }).decision, 'allow');
  assert.equal(evaluateToolPermission({ mode: 'build', permissionMode: 'allow-workspace', toolName: 'search_web', risk: 'external-paid' }).decision, 'ask');
});

test('chatTurn supports OpenAI-compatible/Ollama no-auth, Anthropic tool_use, and SSE streaming', async () => {
  const seen = [];
  const ollama = await chatTurn({
    provider: 'ollama',
    model: 'llama3.2',
    authMode: 'none',
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: async (url, opts) => {
      seen.push({ url, headers: opts.headers });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(seen[0].url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(seen[0].headers.Authorization, undefined);
  assert.equal(ollama.text, 'hello');

  const anthropic = await chatTurn({
    provider: 'anthropic',
    apiKey: 'ant-test-key',
    messages: [{ role: 'user', content: 'list' }],
    tools: [{ name: 'list_projects', description: 'List', parameters: { type: 'object', properties: {} } }],
    fetchImpl: async (url, opts) => {
      assert.equal(url, 'https://api.anthropic.com/v1/messages');
      assert.equal(opts.headers['x-api-key'], 'ant-test-key');
      return new Response(JSON.stringify({ content: [{ type: 'tool_use', id: 'tu_1', name: 'list_projects', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 9, output_tokens: 4 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(anthropic.toolCalls[0].name, 'list_projects');

  const deltas = [];
  const sseBody = [
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"lo!"}}]}\n\n',
    'data: [DONE]\n\n'
  ].join('');
  const streamed = await chatTurn({
    provider: 'openrouter',
    apiKey: 'or-test',
    stream: true,
    messages: [{ role: 'user', content: 'greet' }],
    onEvent: e => { if (e.type === 'assistant_delta') deltas.push(e.delta); },
    fetchImpl: async () => new Response(sseBody, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  });
  assert.equal(streamed.text, 'Hello!');
  assert.deepEqual(deltas, ['Hel', 'lo!']);
});

test('runAgentTurn pauses on approval in ask mode, resumes on allow, blocks duplicates, and persists sessions', async () => {
  const sessionsDir = await mkdtemp(path.join(os.tmpdir(), 'ms-harness-sess-'));
  try {
    let executed = 0;
    const tools = [
      { name: 'list_projects', risk: 'read', description: 'List', parameters: { type: 'object', properties: {} }, execute: async () => ({ projects: ['demo'] }) },
      { name: 'save_project', risk: 'write', description: 'Save', parameters: { type: 'object', properties: {} }, execute: async args => { executed += 1; return { saved: true, id: args.id }; } }
    ];
    let turn = 0;
    const chatImpl = async ({ messages }) => {
      turn += 1;
      if (turn === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'save_project', args: { id: 'demo' } }], usage: { inputTokens: 10, outputTokens: 5 } };
      assert.ok(messages.some(m => m.role === 'tool' && m.content.includes('"saved":true')));
      return { text: 'Saved demo.', toolCalls: [], usage: { inputTokens: 12, outputTokens: 4 } };
    };

    const session = await createSession({ mode: 'build', permissionMode: 'ask', sessionsDir });
    const paused = await runAgentTurn({ session, userMessage: 'Save demo', llmConfig: { provider: 'openrouter', model: 'test' }, tools, sessionsDir, chatImpl });
    assert.equal(paused.status, 'awaiting-approval');
    assert.equal(executed, 0);
    assert.ok(paused.pendingApproval?.approvalId);

    const resumed = await runAgentTurn({
      session: await loadSession(session.id, { sessionsDir }),
      approvalDecision: { approvalId: paused.pendingApproval.approvalId, decision: 'allow', args: { id: 'demo' } },
      llmConfig: { provider: 'openrouter', model: 'test' },
      tools,
      sessionsDir,
      chatImpl
    });
    assert.equal(resumed.status, 'completed');
    assert.equal(executed, 1);
    assert.equal(resumed.assistantMessage.content, 'Saved demo.');

    const forked = await forkSession(session.id, { sessionsDir });
    assert.notEqual(forked.id, session.id);
    assert.equal((await listSessions({ sessionsDir })).length, 2);
    await deleteSession(forked.id, { sessionsDir });
    assert.equal((await listSessions({ sessionsDir })).length, 1);

    // Compaction never starts with an orphaned tool message.
    const compacted = compactSessionMessages([
      { role: 'user', content: 'start' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'a' }] },
      { role: 'tool', toolCallId: 'a', content: '{}' },
      { role: 'assistant', content: 'done' }
    ], 3);
    assert.notEqual(compacted[1].role, 'tool');
  } finally {
    await rm(sessionsDir, { recursive: true, force: true });
  }
});

test('runAgentTurn blocks write tools in plan mode and respects duplicate-call guard', async () => {
  let writeCalled = false;
  const tools = [
    { name: 'save_project', risk: 'write', description: 'Save', parameters: { type: 'object', properties: {} }, execute: async () => { writeCalled = true; return {}; } },
    { name: 'read_project', risk: 'read', description: 'Read', parameters: { type: 'object', properties: {} }, execute: async () => ({ ok: true }) }
  ];
  let step = 0;
  const chatImpl = async () => {
    step += 1;
    if (step === 1) return { text: '', toolCalls: [{ id: 'w1', name: 'save_project', args: {} }], usage: {} };
    if (step <= 4) return { text: '', toolCalls: [{ id: 'r' + step, name: 'read_project', args: { id: 'same' } }], usage: {} };
    return { text: 'Stopped safely.', toolCalls: [], usage: {} };
  };
  const session = { id: 'sess-plan-test', mode: 'plan', permissionMode: 'allow-workspace', messages: [], usage: { inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0 } };
  const res = await runAgentTurn({ session, userMessage: 'try write', llmConfig: { provider: 'openrouter', model: 'test' }, tools, chatImpl });
  assert.equal(res.status, 'completed');
  assert.equal(writeCalled, false);
  assert.ok(res.events.some(e => e.type === 'tool_result' && e.denied === true));
  assert.ok(res.events.some(e => e.type === 'tool_result' && String(e.result).includes('Duplicate tool call blocked')));
});
