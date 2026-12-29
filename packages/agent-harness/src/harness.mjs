import { repairAndValidateToolArgs } from './input-repair.mjs';
import { chatTurn } from './llm-client.mjs';
import { canGrantSessionAllow, evaluateToolPermission, hashToolArgs, verifyApprovalMatch } from './permissions.mjs';
import { compactSessionMessages, normalizeSession, saveSession } from './session-store.mjs';
import { buildSystemPrompt } from './system-prompt.mjs';
import { truncateToolOutput } from './tool-output.mjs';

// Stateful Motion Studio agent harness incorporating lessons from OpenCode v2.6.7:
//   - Plan (read-only) vs Build (execute) runtime boundaries
//   - Composable permissions + session-scoped allow-always (write/render only)
//     + SHA-256 argument digest binding on every approval prompt
//   - Queued multi-tool-call approvals (pendingToolQueue) so approving/denying
//     one call cleanly resumes the remaining calls in the same assistant turn
//   - Schema-guided input repair + UTF-8 head/tail truncation with spill files
//   - Per-tool execution timeouts + cooperative AbortSignal cancellation
//   - Identical (tool, argsSha256) doom-loop breaker (added beyond OpenCode v2)
//   - Constructive rejection steering feedback + inbox steer draining at step boundaries

const TOOL_TIMEOUT_MS = {
  read: 30_000,
  write: 60_000,
  'external-paid': 120_000,
  'mcp-write': 120_000,
  render: 900_000
};

async function runWithTimeout(fn, timeoutMs, signal) {
  const timeoutCtrl = new AbortController();
  const timer = setTimeout(() => timeoutCtrl.abort(new Error(`Tool execution timed out after ${Math.round(timeoutMs / 1000)}s.`)), timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeoutCtrl.signal]) : timeoutCtrl.signal;
  try {
    return await fn(combined);
  } finally {
    clearTimeout(timer);
  }
}

async function formatToolOutput(value, { sessionsDir, toolCallId }) {
  const res = await truncateToolOutput(value, { sessionsDir, toolCallId });
  return res;
}

export async function runAgentTurn({
  session,
  userMessage = null,
  approvalDecision = null,
  approvalSigner = null,
  llmConfig,
  tools = [],
  configuredSlots = [],
  skillNames = [],
  sessionsDir,
  maxSteps = 12,
  signal,
  fetchImpl = fetch,
  chatImpl = chatTurn,
  onEvent = () => {}
} = {}) {
  if (!session || typeof session !== 'object') throw new Error('A session object is required.');
  if (!llmConfig || typeof llmConfig !== 'object') throw new Error('llmConfig is required.');
  normalizeSession(session);

  const stepCap = Math.min(25, Math.max(1, Number(maxSteps) || 12));
  const toolMap = new Map(tools.map(t => [t.name, t]));
  const activeMode = session.mode === 'plan' ? 'plan' : 'build';
  const activePerm = session.permissionMode === 'allow-workspace' ? 'allow-workspace' : 'ask';
  const events = [];
  const emit = evt => { events.push(evt); onEvent(evt); };
  const persist = async () => {
    if (sessionsDir) await saveSession(session, { sessionsDir });
  };

  emit({ type: 'session_start', sessionId: session.id, mode: activeMode, permissionMode: activePerm });

  const executeToolCall = async (tc, seenCalls) => {
    const tool = toolMap.get(tc.name);
    if (!tool) {
      const serialized = JSON.stringify({ error: 'Unknown tool: ' + tc.name });
      session.messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: serialized, meta: { ok: false, durationMs: 0 } });
      emit({ type: 'tool_result', toolCallId: tc.id, name: tc.name, ok: false, durationMs: 0, result: serialized });
      return { status: 'done' };
    }

    const check = repairAndValidateToolArgs(tc.args ?? {}, tool.parameters);
    const repairedArgs = check.args;
    if (!check.ok) {
      const serialized = JSON.stringify({ error: 'Invalid arguments for ' + tool.name + ': ' + check.issues.join('; '), repairs: check.repairs });
      session.messages.push({ role: 'tool', toolCallId: tc.id, name: tool.name, content: serialized, meta: { ok: false, durationMs: 0, repairs: check.repairs } });
      emit({ type: 'tool_result', toolCallId: tc.id, name: tool.name, ok: false, durationMs: 0, result: serialized });
      return { status: 'done' };
    }

    const callSig = tool.name + ':' + hashToolArgs(repairedArgs);
    if (seenCalls) {
      const priorCount = seenCalls.get(callSig) || 0;
      seenCalls.set(callSig, priorCount + 1);
      if (priorCount >= 2) {
        const serialized = JSON.stringify({ error: 'Duplicate tool call blocked to prevent an infinite loop: ' + tool.name });
        session.messages.push({ role: 'tool', toolCallId: tc.id, name: tool.name, content: serialized, meta: { ok: false, durationMs: 0, loopBlocked: true } });
        emit({ type: 'tool_result', toolCallId: tc.id, name: tool.name, ok: false, durationMs: 0, result: serialized });
        return { status: 'done' };
      }
    }

    const perm = evaluateToolPermission({
      mode: activeMode,
      permissionMode: activePerm,
      sessionAllowTools: session.sessionPermissions,
      toolName: tool.name,
      risk: tool.risk,
      args: repairedArgs
    });
    if (perm.decision === 'deny') {
      const serialized = JSON.stringify({ denied: true, reason: perm.reason });
      session.messages.push({ role: 'tool', toolCallId: tc.id, name: tool.name, content: serialized, meta: { ok: false, denied: true, risk: perm.risk, durationMs: 0 } });
      emit({ type: 'tool_result', toolCallId: tc.id, name: tool.name, ok: false, denied: true, risk: perm.risk, durationMs: 0, result: serialized });
      return { status: 'done' };
    }
    if (perm.decision === 'ask') {
      session.pendingApproval = { ...perm.pendingApproval, toolCallId: tc.id };
      return { status: 'ask' };
    }

    const startedAt = Date.now();
    emit({ type: 'tool_running', toolCallId: tc.id, name: tool.name, risk: perm.risk, args: repairedArgs, repairs: check.repairs });
    const timeoutMs = TOOL_TIMEOUT_MS[perm.risk] || 60_000;
    try {
      const result = await runWithTimeout(
        combinedSignal => tool.execute(repairedArgs, { signal: combinedSignal, session }),
        timeoutMs,
        signal
      );
      const durationMs = Date.now() - startedAt;
      const out = await formatToolOutput(result, { sessionsDir, toolCallId: tc.id });
      const content = check.repairs.length ? `<tool-repair>${check.repairs.join('; ')}</tool-repair>\n${out.text}` : out.text;
      session.usage.toolCalls += 1;
      session.messages.push({
        role: 'tool',
        toolCallId: tc.id,
        name: tool.name,
        content,
        meta: { ok: true, risk: perm.risk, durationMs, truncated: out.truncated, spillFile: out.spillFile, repairs: check.repairs }
      });
      emit({ type: 'tool_result', toolCallId: tc.id, name: tool.name, ok: true, risk: perm.risk, durationMs, truncated: out.truncated, spillFile: out.spillFile, result: content });
      return { status: 'done' };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const serialized = JSON.stringify({ error: error?.message || String(error) });
      session.messages.push({ role: 'tool', toolCallId: tc.id, name: tool.name, content: serialized, meta: { ok: false, risk: perm.risk, durationMs } });
      emit({ type: 'tool_result', toolCallId: tc.id, name: tool.name, ok: false, risk: perm.risk, durationMs, result: serialized });
      return { status: 'done' };
    }
  };

  const seenCalls = new Map();

  // Resume a paused approval + drain any remaining queued tool calls from the
  // same assistant message before calling the LLM again.
  if (approvalDecision) {
    const pending = session.pendingApproval;
    const match = verifyApprovalMatch(pending, approvalDecision.approvalId, approvalDecision.args);
    if (!match.valid) throw new Error(match.reason);
    const tool = toolMap.get(pending.toolName);
    session.pendingApproval = null;

    if (approvalDecision.decision === 'allow') {
      if (approvalDecision.allowScope === 'session' && canGrantSessionAllow(pending.risk) && !session.sessionPermissions.includes(pending.toolName)) {
        session.sessionPermissions.push(pending.toolName);
      }
      if (!tool) {
        const msg = { role: 'tool', toolCallId: pending.toolCallId, name: pending.toolName, content: JSON.stringify({ error: 'Tool no longer registered: ' + pending.toolName }), meta: { ok: false, durationMs: 0 } };
        session.messages.push(msg);
        emit({ type: 'tool_result', toolCallId: pending.toolCallId, name: pending.toolName, ok: false, durationMs: 0, result: msg.content });
      } else {
        const startedAt = Date.now();
        emit({ type: 'tool_running', toolCallId: pending.toolCallId, name: pending.toolName, risk: pending.risk, args: pending.args ?? {} });
        const timeoutMs = TOOL_TIMEOUT_MS[pending.risk] || 60_000;
        try {
          const result = await runWithTimeout(
            combinedSignal => tool.execute(pending.args ?? {}, {
              signal: combinedSignal,
              session,
              signToolApproval: typeof approvalSigner === 'function' ? approvalSigner : null
            }),
            timeoutMs,
            signal
          );
          const durationMs = Date.now() - startedAt;
          const out = await formatToolOutput(result, { sessionsDir, toolCallId: pending.toolCallId });
          session.usage.toolCalls += 1;
          session.messages.push({ role: 'tool', toolCallId: pending.toolCallId, name: pending.toolName, content: out.text, meta: { ok: true, risk: pending.risk, durationMs, truncated: out.truncated, spillFile: out.spillFile } });
          emit({ type: 'tool_result', toolCallId: pending.toolCallId, name: pending.toolName, ok: true, risk: pending.risk, durationMs, truncated: out.truncated, spillFile: out.spillFile, result: out.text });
        } catch (error) {
          const durationMs = Date.now() - startedAt;
          const serialized = JSON.stringify({ error: error?.message || String(error) });
          session.messages.push({ role: 'tool', toolCallId: pending.toolCallId, name: pending.toolName, content: serialized, meta: { ok: false, risk: pending.risk, durationMs } });
          emit({ type: 'tool_result', toolCallId: pending.toolCallId, name: pending.toolName, ok: false, risk: pending.risk, durationMs, result: serialized });
        }
      }
    } else {
      const feedback = typeof approvalDecision.feedback === 'string' && approvalDecision.feedback.trim()
        ? approvalDecision.feedback.trim().slice(0, 500)
        : null;
      const reason = feedback
        ? `Producer denied execution of ${pending.toolName}. Feedback: ${feedback}`
        : `Producer denied execution of ${pending.toolName}.`;
      const serialized = JSON.stringify({ denied: true, reason });
      session.messages.push({ role: 'tool', toolCallId: pending.toolCallId, name: pending.toolName, content: serialized, meta: { ok: false, denied: true, risk: pending.risk, durationMs: 0 } });
      emit({ type: 'tool_result', toolCallId: pending.toolCallId, name: pending.toolName, ok: false, denied: true, risk: pending.risk, durationMs: 0, result: serialized });
    }

    // Continue processing any remaining queued calls from the same assistant turn.
    while (session.pendingToolQueue.length > 0) {
      const nextTc = session.pendingToolQueue.shift();
      emit({ type: 'tool_call', toolCallId: nextTc.id, name: nextTc.name, args: nextTc.args ?? {} });
      const outcome = await executeToolCall(nextTc, seenCalls);
      if (outcome.status === 'ask') {
        await persist();
        emit({ type: 'tool_approval_required', pendingApproval: session.pendingApproval });
        return { session, status: 'awaiting-approval', pendingApproval: session.pendingApproval, assistantMessage: session.messages.findLast(m => m.role === 'assistant') || null, steps: 0, events };
      }
    }
    await persist();
  } else if (typeof userMessage === 'string' && userMessage.trim()) {
    session.pendingApproval = null;
    session.pendingToolQueue = [];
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
    toolNames: tools.map(t => t.name),
    skillNames,
    sessionAllowTools: session.sessionPermissions
  });

  let steps = 0;
  while (steps < stepCap) {
    if (signal?.aborted) {
      await persist();
      emit({ type: 'turn_complete', status: 'cancelled', steps });
      return { session, status: 'cancelled', pendingApproval: null, assistantMessage: null, steps, events };
    }

    // Drain any mid-turn "steer" messages queued while the previous step ran.
    if (session.inbox.length > 0) {
      const steers = [];
      const kept = [];
      for (const item of session.inbox) {
        if (item.delivery === 'steer') steers.push(item);
        else kept.push(item);
      }
      if (steers.length > 0) {
        session.inbox = kept;
        for (const st of steers) {
          session.messages.push({ role: 'user', content: `[steer] ${st.text}`, createdAt: st.createdAt });
          emit({ type: 'steer_applied', id: st.id, text: st.text });
        }
        await persist();
      }
    }

    steps += 1;
    const isLastStep = steps === stepCap;
    const response = await chatImpl({
      provider: llmConfig.provider,
      baseUrl: llmConfig.baseUrl,
      model: llmConfig.model,
      authMode: llmConfig.authMode,
      apiKey: llmConfig.apiKey,
      authToken: llmConfig.authToken,
      system: isLastStep ? system + '\n\nNote: this is the final allowed step for this turn; summarize what is complete and what remains.' : system,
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
      ...(response.reasoning ? { reasoning: response.reasoning } : {}),
      ...(response.toolCalls?.length ? { toolCalls: response.toolCalls } : {}),
      createdAt: new Date().toISOString()
    };
    session.messages.push(assistantMsg);
    await persist();

    if (!response.toolCalls?.length) {
      emit({ type: 'turn_complete', status: 'completed', steps, text: assistantMsg.content });
      return { session, status: 'completed', pendingApproval: null, assistantMessage: assistantMsg, steps, events };
    }

    for (let idx = 0; idx < response.toolCalls.length; idx++) {
      const tc = response.toolCalls[idx];
      emit({ type: 'tool_call', toolCallId: tc.id, name: tc.name, args: tc.args ?? {} });
      const outcome = await executeToolCall(tc, seenCalls);
      if (outcome.status === 'ask') {
        session.pendingToolQueue = response.toolCalls.slice(idx + 1);
        await persist();
        emit({ type: 'tool_approval_required', pendingApproval: session.pendingApproval });
        return { session, status: 'awaiting-approval', pendingApproval: session.pendingApproval, assistantMessage: assistantMsg, steps, events };
      }
    }
    await persist();
  }

  emit({ type: 'turn_complete', status: 'max-steps', steps });
  return { session, status: 'max-steps', pendingApproval: null, assistantMessage: session.messages.at(-1) || null, steps, events };
}
