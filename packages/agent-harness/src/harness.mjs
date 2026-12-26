import { chatTurn } from './llm-client.mjs';
import { evaluateToolPermission, hashToolArgs, verifyApprovalMatch } from './permissions.mjs';
import { compactSessionMessages, saveSession } from './session-store.mjs';
import { buildSystemPrompt } from './system-prompt.mjs';

// Stateful OpenCode-style agent turn processor for Motion Studio:
//   - Plan (read-only) vs Build (execute) modes enforced at runtime
//   - Permission boundary ('ask' pauses with SHA-256 digest; 'allow-workspace'
//     auto-allows local workspace writes/renders while still asking for paid/MCP)
//   - Duplicate tool-call heuristic to prevent runaway loops
//   - Max step bound (default 12, hard cap 25) + AbortSignal cancellation
//   - Atomic session persistence after every turn transition

function summarizeToolResult(value, maxChars = 16000) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return serialized.length > maxChars ? serialized.slice(0, maxChars) + '\n...[truncated]' : serialized;
}

export async function runAgentTurn({
  session,
  userMessage = null,
  approvalDecision = null,
  llmConfig,
  tools = [],
  configuredSlots = [],
  sessionsDir,
  maxSteps = 12,
  signal,
  fetchImpl = fetch,
  chatImpl = chatTurn,
  onEvent = () => {}
} = {}) {
  if (!session || typeof session !== 'object') throw new Error('A session object is required.');
  if (!llmConfig || typeof llmConfig !== 'object') throw new Error('llmConfig is required.');
  const stepCap = Math.min(25, Math.max(1, Number(maxSteps) || 12));
  const toolMap = new Map(tools.map(t => [t.name, t]));
  const activeMode = session.mode === 'plan' ? 'plan' : 'build';
  const activePerm = session.permissionMode === 'allow-workspace' ? 'allow-workspace' : 'ask';
  const events = [];
  const emit = evt => { events.push(evt); onEvent(evt); };
  const persist = async () => {
    if (sessionsDir) await saveSession(session, { sessionsDir });
  };

  session.messages = Array.isArray(session.messages) ? session.messages : [];
  session.usage = session.usage || { inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0 };

  emit({ type: 'session_start', sessionId: session.id, mode: activeMode, permissionMode: activePerm });

  // Resume a paused tool call if an approval decision was provided.
  if (approvalDecision) {
    const pending = session.pendingApproval;
    const match = verifyApprovalMatch(pending, approvalDecision.approvalId, approvalDecision.args);
    if (!match.valid) throw new Error(match.reason);
    const tool = toolMap.get(pending.toolName);
    session.pendingApproval = null;
    if (approvalDecision.decision === 'allow') {
      if (!tool) {
        const msg = { role: 'tool', toolCallId: pending.toolCallId, name: pending.toolName, content: JSON.stringify({ error: 'Tool no longer registered: ' + pending.toolName }) };
        session.messages.push(msg);
        emit({ type: 'tool_result', toolCallId: pending.toolCallId, name: pending.toolName, ok: false, result: msg.content });
      } else {
        try {
          const result = await tool.execute(pending.args ?? {}, { signal, session });
          const serialized = summarizeToolResult(result);
          session.usage.toolCalls += 1;
          session.messages.push({ role: 'tool', toolCallId: pending.toolCallId, name: pending.toolName, content: serialized });
          emit({ type: 'tool_result', toolCallId: pending.toolCallId, name: pending.toolName, ok: true, result: serialized });
        } catch (error) {
          const serialized = JSON.stringify({ error: error?.message || String(error) });
          session.messages.push({ role: 'tool', toolCallId: pending.toolCallId, name: pending.toolName, content: serialized });
          emit({ type: 'tool_result', toolCallId: pending.toolCallId, name: pending.toolName, ok: false, result: serialized });
        }
      }
    } else {
      const serialized = JSON.stringify({ denied: true, reason: 'Producer denied execution of ' + pending.toolName + '.' });
      session.messages.push({ role: 'tool', toolCallId: pending.toolCallId, name: pending.toolName, content: serialized });
      emit({ type: 'tool_result', toolCallId: pending.toolCallId, name: pending.toolName, ok: false, denied: true, result: serialized });
    }
    await persist();
  } else if (typeof userMessage === 'string' && userMessage.trim()) {
    session.pendingApproval = null;
    if (!session.messages.length && (session.title === 'New Motion Studio Chat' || !session.title)) {
      session.title = userMessage.trim().slice(0, 72);
    }
    session.messages.push({ role: 'user', content: userMessage.trim(), createdAt: new Date().toISOString() });
    await persist();
  } else {
    throw new Error('Provide either userMessage or approvalDecision.');
  }

  const system = buildSystemPrompt({
    mode: activeMode,
    permissionMode: activePerm,
    projectId: session.projectId,
    configuredSlots,
    toolNames: tools.map(t => t.name)
  });

  const seenCalls = new Map();
  let steps = 0;

  while (steps < stepCap) {
    if (signal?.aborted) {
      await persist();
      emit({ type: 'turn_complete', status: 'cancelled', steps });
      return { session, status: 'cancelled', pendingApproval: null, assistantMessage: null, steps, events };
    }
    steps += 1;
    const response = await chatImpl({
      provider: llmConfig.provider,
      baseUrl: llmConfig.baseUrl,
      model: llmConfig.model,
      authMode: llmConfig.authMode,
      apiKey: llmConfig.apiKey,
      authToken: llmConfig.authToken,
      system,
      messages: compactSessionMessages(session.messages, 40),
      tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
      stream: Boolean(llmConfig.stream),
      signal,
      fetchImpl,
      onEvent: emit
    });

    session.provider = response.provider || llmConfig.provider;
    session.model = response.model || llmConfig.model;
    session.usage.turns += 1;
    session.usage.inputTokens += response.usage?.inputTokens || 0;
    session.usage.outputTokens += response.usage?.outputTokens || 0;

    const assistantMsg = {
      role: 'assistant',
      content: response.text || '',
      ...(response.toolCalls?.length ? { toolCalls: response.toolCalls } : {}),
      createdAt: new Date().toISOString()
    };
    session.messages.push(assistantMsg);
    await persist();

    if (!response.toolCalls?.length) {
      emit({ type: 'turn_complete', status: 'completed', steps, text: assistantMsg.content });
      return { session, status: 'completed', pendingApproval: null, assistantMessage: assistantMsg, steps, events };
    }

    for (const tc of response.toolCalls) {
      emit({ type: 'tool_call', toolCallId: tc.id, name: tc.name, args: tc.args ?? {} });
      const callSig = tc.name + ':' + hashToolArgs(tc.args ?? {});
      const priorCount = seenCalls.get(callSig) || 0;
      seenCalls.set(callSig, priorCount + 1);
      if (priorCount >= 2) {
        const serialized = JSON.stringify({ error: 'Duplicate tool call blocked to prevent an infinite loop: ' + tc.name });
        session.messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: serialized });
        emit({ type: 'tool_result', toolCallId: tc.id, name: tc.name, ok: false, result: serialized });
        continue;
      }

      const tool = toolMap.get(tc.name);
      if (!tool) {
        const serialized = JSON.stringify({ error: 'Unknown tool: ' + tc.name });
        session.messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: serialized });
        emit({ type: 'tool_result', toolCallId: tc.id, name: tc.name, ok: false, result: serialized });
        continue;
      }

      const perm = evaluateToolPermission({ mode: activeMode, permissionMode: activePerm, toolName: tool.name, risk: tool.risk, args: tc.args ?? {} });
      if (perm.decision === 'deny') {
        const serialized = JSON.stringify({ denied: true, reason: perm.reason });
        session.messages.push({ role: 'tool', toolCallId: tc.id, name: tool.name, content: serialized });
        emit({ type: 'tool_result', toolCallId: tc.id, name: tool.name, ok: false, denied: true, result: serialized });
        continue;
      }
      if (perm.decision === 'ask') {
        session.pendingApproval = { ...perm.pendingApproval, toolCallId: tc.id };
        await persist();
        emit({ type: 'tool_approval_required', pendingApproval: session.pendingApproval });
        return { session, status: 'awaiting-approval', pendingApproval: session.pendingApproval, assistantMessage: assistantMsg, steps, events };
      }

      try {
        const result = await tool.execute(tc.args ?? {}, { signal, session });
        const serialized = summarizeToolResult(result);
        session.usage.toolCalls += 1;
        session.messages.push({ role: 'tool', toolCallId: tc.id, name: tool.name, content: serialized });
        emit({ type: 'tool_result', toolCallId: tc.id, name: tool.name, ok: true, result: serialized });
      } catch (error) {
        const serialized = JSON.stringify({ error: error?.message || String(error) });
        session.messages.push({ role: 'tool', toolCallId: tc.id, name: tool.name, content: serialized });
        emit({ type: 'tool_result', toolCallId: tc.id, name: tool.name, ok: false, result: serialized });
      }
    }
    await persist();
  }

  emit({ type: 'turn_complete', status: 'max-steps', steps });
  return { session, status: 'max-steps', pendingApproval: null, assistantMessage: session.messages.at(-1) || null, steps, events };
}
