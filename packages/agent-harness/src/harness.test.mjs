import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseSlashCommand, formatCommandHelp } from './commands.mjs';
import { repairAndValidateToolArgs } from './input-repair.mjs';
import { chatTurn, listProviderModels } from './llm-client.mjs';
import { evaluateToolPermission } from './permissions.mjs';
import { compactSessionMessages, createSession, deleteSession, enqueueInbox, forkSession, listSessions, loadSession, saveSession, settleStaleToolCalls } from './session-store.mjs';
import { truncateToolOutput } from './tool-output.mjs';
import { runAgentTurn } from './harness.mjs';

test('evaluateToolPermission enforces plan/build, session allow-always, and keeps paid/mcp digest-bound', () => {
  assert.equal(evaluateToolPermission({ mode: 'plan', permissionMode: 'allow-workspace', toolName: 'read_project', risk: 'read' }).decision, 'allow');
  assert.equal(evaluateToolPermission({ mode: 'plan', permissionMode: 'allow-workspace', sessionAllowTools: ['save_project'], toolName: 'save_project', risk: 'write' }).decision, 'deny');
  assert.equal(evaluateToolPermission({ mode: 'build', permissionMode: 'ask', toolName: 'save_project', risk: 'write' }).decision, 'ask');
  assert.equal(evaluateToolPermission({ mode: 'build', permissionMode: 'ask', sessionAllowTools: ['save_project'], toolName: 'save_project', risk: 'write' }).decision, 'allow');
  assert.equal(evaluateToolPermission({ mode: 'build', permissionMode: 'allow-workspace', sessionAllowTools: ['search_web'], toolName: 'search_web', risk: 'external-paid' }).decision, 'ask');
  assert.equal(evaluateToolPermission({ mode: 'build', permissionMode: 'allow-workspace', sessionAllowTools: ['ext_write'], toolName: 'ext_write', risk: 'mcp-write' }).decision, 'ask');
  assert.equal(evaluateToolPermission({ mode: 'build', permissionMode: 'allow-workspace', toolName: 'render_hyperframes', risk: 'render' }).decision, 'allow');
});

test('repairAndValidateToolArgs coerces stringified JSON/scalars and formats missing params', () => {
  const schema = {
    type: 'object',
    required: ['projectId', 'width'],
    properties: {
      projectId: { type: 'string' },
      width: { type: 'integer' },
      dryRun: { type: 'boolean' },
      project: { type: 'object' }
    }
  };
  const ok = repairAndValidateToolArgs(JSON.stringify({ projectId: 'demo', width: '1920', dryRun: 'true', project: '{"a":1}' }), schema);
  assert.equal(ok.ok, true);
  assert.equal(ok.args.width, 1920);
  assert.equal(ok.args.dryRun, true);
  assert.deepEqual(ok.args.project, { a: 1 });
  assert.ok(ok.repairs.length >= 3);

  const bad = repairAndValidateToolArgs({ width: 'nope' }, schema);
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.some(i => i.includes('projectId')));
  assert.ok(bad.issues.some(i => i.includes('width')));
});

test('truncateToolOutput splits head/tail safely and writes 0600 spill file', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-spill-'));
  try {
    const big = Array.from({ length: 2500 }, (_, i) => `line-${i} 😀 payload`).join('\n');
    const out = await truncateToolOutput(big, { maxLines: 100, maxBytes: 4096, sessionsDir: dir, toolCallId: 'c/1' });
    assert.equal(out.truncated, true);
    assert.ok(out.text.includes('line-0'));
    assert.ok(out.text.includes('line-2499'));
    assert.ok(out.spillFile);
    const saved = await readFile(out.spillFile, 'utf8');
    assert.equal(saved, big);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parseSlashCommand resolves built-in commands and ignores plain text', () => {
  assert.equal(parseSlashCommand('hello world'), null);
  assert.equal(parseSlashCommand('/unknown'), null);
  const effects = parseSlashCommand('/effects glow');
  assert.equal(effects.command.name, 'effects');
  assert.equal(effects.arg, 'glow');
  assert.match(formatCommandHelp(), /\/compact/);
});

test('chatTurn supports OpenAI SSE, Anthropic SSE with thinking deltas, typed retries, and live model discovery', async () => {
  const ollama = await chatTurn({
    provider: 'ollama',
    model: 'llama3.2',
    authMode: 'none',
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: async (url, opts) => {
      assert.equal(url, 'http://127.0.0.1:11434/v1/chat/completions');
      assert.equal(opts.headers.Authorization, undefined);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(ollama.text, 'hello');

  // Anthropic SSE streaming with thinking + text + tool_use
  const sseAnthropic = [
    'data: {"type":"message_start","message":{"usage":{"input_tokens":11}}}\n\n',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Checking "}}\n\n',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Done."}}\n\n',
    'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu_9","name":"list_projects"}}\n\n',
    'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{}"}}\n\n',
    'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":7}}\n\n'
  ].join('');
  const thinkDeltas = [];
  const textDeltas = [];
  const ant = await chatTurn({
    provider: 'anthropic',
    apiKey: 'ant-test-key',
    stream: true,
    messages: [{ role: 'user', content: 'go' }],
    onEvent: e => {
      if (e.type === 'reasoning_delta') thinkDeltas.push(e.delta);
      if (e.type === 'assistant_delta') textDeltas.push(e.delta);
    },
    fetchImpl: async () => new Response(sseAnthropic, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  });
  assert.equal(ant.reasoning, 'Checking ');
  assert.equal(ant.text, 'Done.');
  assert.equal(ant.toolCalls[0].name, 'list_projects');
  assert.equal(ant.usage.inputTokens, 11);
  assert.equal(ant.usage.outputTokens, 7);
  assert.deepEqual(thinkDeltas, ['Checking ']);
  assert.deepEqual(textDeltas, ['Done.']);

  // Typed retry on HTTP 429 with retry-after: 0
  let calls = 0;
  const events = [];
  const retried = await chatTurn({
    provider: 'openrouter',
    apiKey: 'or-test',
    messages: [{ role: 'user', content: 'ping' }],
    onEvent: e => events.push(e),
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return new Response(JSON.stringify({ error: { message: 'rate limit' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'pong' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(calls, 2);
  assert.equal(retried.text, 'pong');
  assert.ok(events.some(e => e.type === 'retry_scheduled'));

  const discovered = await listProviderModels({
    provider: 'ollama',
    authMode: 'none',
    fetchImpl: async url => {
      assert.equal(url, 'http://127.0.0.1:11434/api/tags');
      return new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.deepEqual(discovered.models, [{ id: 'qwen2.5:7b', label: 'qwen2.5:7b' }]);
});

test('runAgentTurn queues multi-tool-call approvals, supports session allow-always, denial feedback, steer inbox, and doom-loop guard', async () => {
  const sessionsDir = await mkdtemp(path.join(os.tmpdir(), 'ms-harness-sess-'));
  try {
    const ran = [];
    const tools = [
      { name: 'list_projects', risk: 'read', description: 'List', parameters: { type: 'object', properties: {} }, execute: async () => ({ projects: ['demo'] }) },
      { name: 'save_project', risk: 'write', description: 'Save', parameters: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }, execute: async args => { ran.push('save:' + args.id); return { saved: true, id: args.id }; } }
    ];
    let turn = 0;
    const chatImpl = async ({ messages }) => {
      turn += 1;
      if (turn === 1) {
        return {
          text: 'Saving both.',
          toolCalls: [
            { id: 'c1', name: 'save_project', args: { id: 'one' } },
            { id: 'c2', name: 'save_project', args: { id: 'two' } }
          ],
          usage: { inputTokens: 10, outputTokens: 5 }
        };
      }
      assert.ok(messages.some(m => m.toolCallId === 'c1' && m.content.includes('"saved":true')));
      assert.ok(messages.some(m => m.toolCallId === 'c2' && m.content.includes('"saved":true')));
      assert.ok(messages.some(m => m.role === 'user' && m.content.includes('keep titles short')));
      return { text: 'Both saved.', toolCalls: [], usage: { inputTokens: 14, outputTokens: 4 } };
    };

    const session = await createSession({ mode: 'build', permissionMode: 'ask', sessionsDir });
    const paused = await runAgentTurn({ session, userMessage: 'Save two projects', llmConfig: { provider: 'openrouter', model: 'm' }, tools, sessionsDir, chatImpl });
    assert.equal(paused.status, 'awaiting-approval');
    assert.equal(paused.pendingApproval.toolName, 'save_project');
    assert.equal(paused.session.pendingToolQueue.length, 1);

    // Enqueue a steer message to be drained before next LLM step
    await enqueueInbox(session.id, { text: 'keep titles short', delivery: 'steer', sessionsDir });
    const reloaded = await loadSession(session.id, { sessionsDir });

    // Allow with session scope — c2 in pendingToolQueue runs immediately via session rule!
    const resumed = await runAgentTurn({
      session: reloaded,
      approvalDecision: { approvalId: paused.pendingApproval.approvalId, decision: 'allow', allowScope: 'session' },
      llmConfig: { provider: 'openrouter', model: 'm' },
      tools,
      sessionsDir,
      chatImpl
    });
    assert.equal(resumed.status, 'completed');
    assert.deepEqual(ran, ['save:one', 'save:two']);
    assert.ok(resumed.session.sessionPermissions.includes('save_project'));

    // Denial feedback steering
    let sawFeedback = false;
    const denySession = await createSession({ mode: 'build', permissionMode: 'ask', sessionsDir });
    const denyChat = async ({ messages }) => {
      if (!messages.some(m => m.role === 'tool')) return { text: '', toolCalls: [{ id: 'd1', name: 'save_project', args: { id: 'x' } }], usage: {} };
      sawFeedback = messages.some(m => m.role === 'tool' && m.content.includes('use draft id first'));
      return { text: 'Okay, switching plan.', toolCalls: [], usage: {} };
    };
    const p2 = await runAgentTurn({ session: denySession, userMessage: 'Save x', llmConfig: { provider: 'openrouter', model: 'm' }, tools, sessionsDir, chatImpl: denyChat });
    const afterDeny = await runAgentTurn({
      session: p2.session,
      approvalDecision: { approvalId: p2.pendingApproval.approvalId, decision: 'deny', feedback: 'use draft id first' },
      llmConfig: { provider: 'openrouter', model: 'm' },
      tools,
      sessionsDir,
      chatImpl: denyChat
    });
    assert.equal(afterDeny.status, 'completed');
    assert.equal(sawFeedback, true);

    // Crash recovery settles orphaned tool call IDs on load
    const crashed = await createSession({ mode: 'build', sessionsDir });
    crashed.messages.push({ role: 'assistant', content: '', toolCalls: [{ id: 'orphan-1', name: 'list_projects', args: {} }] });
    await saveSession(crashed, { sessionsDir });
    const recovered = await loadSession(crashed.id, { sessionsDir });
    assert.ok(recovered.messages.some(m => m.role === 'tool' && m.toolCallId === 'orphan-1' && m.meta?.interrupted === true));
    assert.equal(settleStaleToolCalls(recovered), 0);

    // Doom-loop detector
    const loopSess = await createSession({ mode: 'build', permissionMode: 'allow-workspace', sessionsDir });
    let loopStep = 0;
    let sawLoopBlock = false;
    const loopChat = async ({ messages }) => {
      loopStep += 1;
      if (loopStep <= 3) return { text: '', toolCalls: [{ id: 'l' + loopStep, name: 'list_projects', args: {} }], usage: {} };
      sawLoopBlock = messages.some(m => m.role === 'tool' && m.content.includes('Duplicate tool call blocked'));
      return { text: 'Stopped looping.', toolCalls: [], usage: {} };
    };
    const loopRes = await runAgentTurn({ session: loopSess, userMessage: 'loop', llmConfig: { provider: 'openrouter', model: 'm' }, tools, sessionsDir, chatImpl: loopChat });
    assert.equal(loopRes.status, 'completed');
    assert.equal(sawLoopBlock, true);

    // Fork / list / compact / delete
    const forked = await forkSession(resumed.session.id, { sessionsDir });
    assert.ok((await listSessions({ sessionsDir })).some(s => s.id === forked.id));
    await deleteSession(forked.id, { sessionsDir });
    const many = [
      { role: 'user', content: 'start' },
      ...Array.from({ length: 50 }, (_, i) => i % 2 === 0
        ? { role: 'assistant', content: '', toolCalls: [{ id: 't' + i, name: 'list_projects', args: {} }] }
        : { role: 'tool', toolCallId: 't' + (i - 1), name: 'list_projects', content: 'x'.repeat(2000) })
    ];
    const compacted = compactSessionMessages(many, 12);
    assert.equal(compacted[0].role, 'user');
    assert.notEqual(compacted[1].role, 'tool');
  } finally {
    await rm(sessionsDir, { recursive: true, force: true });
  }
});
