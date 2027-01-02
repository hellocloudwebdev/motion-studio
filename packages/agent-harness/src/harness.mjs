import { createRunEventBuffer, summarizeSafeReasoningStatus } from './event-stream.mjs';
import { repairAndValidateToolArgs } from './input-repair.mjs';
import { chatTurn, isContextOverflowError } from './llm-client.mjs';
import { canGrantSessionAllow, evaluateToolPermission, hashToolArgs, verifyApprovalMatch } from './permissions.mjs';
import { compactSessionWithMeta, normalizeSession, saveSession, settleStaleToolCalls } from './session-store.mjs';
import { buildSystemPrompt } from './system-prompt.mjs';
import { truncateToolOutput } from './tool-output.mjs';

// Stateful Motion Studio agent harness incorporating OpenCode v2.6.7 patterns:
//   - Plan (read-only) vs Build (execute) runtime boundaries
//   - Composable permissions + session-scoped allow-always (write/render only)
//     + SHA-256 argument digest binding on every approval prompt
//   - Queued multi-tool-call approvals (pendingToolQueue) + stale call settlement
//     when a new user message or abort interrupts an open approval
//   - Schema-guided input repair + UTF-8 head/tail truncation with spill files
//   - Per-tool execution timeouts + cooperative AbortSignal cancellation
//   - Loop breaker: identical (tool, argsSha256) >= 2 AND failure-equivalence
//     streaks >= 3 (seeded across approval resumes within the same user turn)
//   - Budget-aware compaction + grounded [context-compacted] summary + automatic
//     one-shot retry on provider context-length overflow errors
//   - Wired agentProfile, activeSkills, customInstructions, and attachments
//   - Constructive rejection steering feedback + inbox steer/input surfacing

const TOOL_TIMEOUT_MS = {
  read: 30_000,
  write: 60_000,
  'external-paid': 120_000,
  'mcp-write': 120_000,
  render: 900_000
};

const MAX_DUPLICATE_CALLS = 2;
const MAX_FAILURE_STREAK = 3;

export function normalizeErrorSignature(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '<uuid>')
    .replace(/\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(?:\.\d+)?z\b/g, '<ts>')
    .replace(/\b[0-9a-f]{16,}\b/g, '<hex>')
    .replace(/\b\d+\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function seedLoopStateFromCurrentTurn(messages) {
  const seenCalls = new Map();
  const failureStreaks = new Map();
  if (!Array.isArray(messages) || !messages.length) return { seenCalls, failureStreaks };

  // Start after the latest non-compacted user message so each user turn gets a fresh loop budget.
  let startIdx = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user' && !messages[i]?.meta?.compacted) {
      startIdx = i + 1;
      break;
    }
  }
  const argByCallId = new Map();
  for (let i = startIdx; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg?.role === 'assistant' && Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        if (tc?.id && tc?.name) argByCallId.set(tc.id, { name: tc.name, args: tc.args ?? {} });
      }
    } else if (msg?.role === 'tool' && msg.toolCallId) {
      const rec = argByCallId.get(msg.toolCallId);
      if (rec) {
        const sig = rec.name + ':' + hashToolArgs(rec.args);
        seenCalls.set(sig, (seenCalls.get(sig) || 0) + 1);
      }
      if (msg.meta?.ok === false && !msg.meta?.denied && !msg.meta?.loopBlocked) {
        const errSig = normalizeErrorSignature(msg.content);
        const prev = failureStreaks.get(msg.name);
        if (prev && prev.errSig === errSig) prev.count += 1;
        else failureStreaks.set(msg.name, { errSig, count: 1 });
      } else if (msg.meta?.ok === true) {
        failureStreaks.delete(msg.name);
      }
    }
  }
  return { seenCalls, failureStreaks };
}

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
  return truncateToolOutput(value, { sessionsDir, toolCallId });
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
  activeSkills = [],
  agentProfile = null,
  customInstructions = undefined,
  attachments = undefined,
  sessionsDir,
  maxSteps = 12,
  runId = null,
  eventBuffer = null,
  exposeRawReasoning = false,
  signal,
  fetchImpl = fetch,
  chatImpl = chatTurn,
  onEvent = () => {}
} = {}) {
  if (!session || typeof session !== 'object') throw new Error('A session object is required.');
  if (!llmConfig || typeof llmConfig !== 'object') throw new Error('llmConfig is required.');
  normalizeSession(session);

  const turnStartedAt = Date.now();
  const activeRunId = runId || `turn-${turnStartedAt}`;
  const buffer = eventBuffer || createRunEventBuffer();
  const stepCap = Math.min(25, Math.max(1, Number(maxSteps) || 12));
  const toolMap = new Map(tools.map(t => [t.name, t]));
  const activeMode = session.mode === 'plan' ? 'plan' : 'build';
  const activePerm = session.permissionMode === 'allow-workspace' ? 'allow-workspace' : 'ask';
  const resolvedCustomInstructions = customInstructions !== undefined ? customInstructions : session.customInstructions;
  const resolvedAttachments = attachments !== undefined ? attachments : session.attachments;
  const events = [];
  let emittedReasoningStatusForStep = false;
  const emit = evt => {
    if (evt?.type === 'reasoning_delta' && !exposeRawReasoning) {
      if (emittedReasoningStatusForStep) return;
      emittedReasoningStatusForStep = true;
      const safeEvt = buffer.append(
        { type: 'assistant.reasoning.status', status: summarizeSafeReasoningStatus(steps || 1) },
        { runId: activeRunId, sessionId: session.id }
      );
      events.push(safeEvt);
      onEvent(safeEvt);
      return;
    }
    const wrapped = buffer.append(evt, { runId: activeRunId, sessionId: session.id });
    events.push(wrapped);
    onEvent(wrapped);
  };
  const persist = async () => {
    if (sessionsDir) await saveSession(session, { sessionsDir });
  };
  const pendingInboxCount = () => session.inbox.filter(item => item?.delivery === 'input').length;

  emit({ type: 'session_start', sessionId: session.id, mode: activeMode, permissionMode: activePerm });
  emit({
    type: 'active_context',
    profileId: agentProfile?.id || session.agentProfileId || null,
    profileName: agentProfile?.name || null,
    skills: Array.isArray(activeSkills) ? activeSkills.map(s => s.id).filter(Boolean) : [],
    hasCustomInstructions: Boolean(typeof resolvedCustomInstructions === 'string' && resolvedCustomInstructions.trim()),
    attachmentCount: Array.isArray(resolvedAttachments) ? resolvedAttachments.length : 0
  });

  const recordToolFailure = (failureStreaks, toolName, errText) => {
    const errSig = normalizeErrorSignature(errText);
    const prev = failureStreaks.get(toolName);
    if (prev && prev.errSig === errSig) {
      prev.count += 1;
      return prev.count;
    }
    failureStreaks.set(toolName, { errSig, count: 1 });
    return 1;
  };

  const executeToolCall = async (tc, seenCalls, failureStreaks) => {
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
      if (priorCount >= MAX_DUPLICATE_CALLS) {
        const serialized = JSON.stringify({
          error: `Duplicate tool call blocked to prevent an infinite loop: ${tool.name}. Change arguments, use a different tool, or summarize what is blocked.`
        });
        session.messages.push({ role: 'tool', toolCallId: tc.id, name: tool.name, content: serialized, meta: { ok: false, durationMs: 0, loopBlocked: true } });
        emit({ type: 'tool_result', toolCallId: tc.id, name: tool.name, ok: false, loopBlocked: true, durationMs: 0, result: serialized });
        return { status: 'done' };
      }
    }

    const streak = failureStreaks?.get(tool.name);
    if (streak && streak.count >= MAX_FAILURE_STREAK) {
      const serialized = JSON.stringify({
        error: `Repeated failure circuit-breaker triggered for ${tool.name} (${streak.count} consecutive matching failures). Change strategy or ask the producer for help instead of retrying.`
      });
      session.messages.push({ role: 'tool', toolCallId: tc.id, name: tool.name, content: serialized, meta: { ok: false, durationMs: 0, loopBlocked: true } });
      emit({ type: 'tool_result', toolCallId: tc.id, name: tool.name, ok: false, loopBlocked: true, durationMs: 0, result: serialized });
      return { status: 'done' };
    }

    const effectiveRisk = typeof tool.resolveRisk === 'function'
      ? tool.resolveRisk(repairedArgs)
      : tool.risk;
    const perm = evaluateToolPermission({
      mode: activeMode,
      permissionMode: activePerm,
      sessionAllowTools: session.sessionPermissions,
      toolName: tool.name,
      risk: effectiveRisk,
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
      failureStreaks?.delete(tool.name);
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
      const errMsg = error?.message || String(error);
      const serialized = JSON.stringify({ error: errMsg });
      if (failureStreaks) recordToolFailure(failureStreaks, tool.name, errMsg);
      session.messages.push({ role: 'tool', toolCallId: tc.id, name: tool.name, content: serialized, meta: { ok: false, risk: perm.risk, durationMs } });
      emit({ type: 'tool_result', toolCallId: tc.id, name: tool.name, ok: false, risk: perm.risk, durationMs, result: serialized });
      return { status: 'done' };
    }
  };

  let seenCalls = new Map();
  let failureStreaks = new Map();

  // Resume a paused approval + drain any remaining queued tool calls from the
  // same assistant message before calling the LLM again.
  if (approvalDecision) {
    ({ seenCalls, failureStreaks } = seedLoopStateFromCurrentTurn(session.messages));
    const pending = session.pendingApproval;
    const match = verifyApprovalMatch(pending, approvalDecision.approvalId, approvalDecision.args);
    if (!match.valid) throw new Error(match.reason);
    const tool = toolMap.get(pending.toolName);
    session.pendingApproval = null;

    const approvedSig = pending.toolName + ':' + hashToolArgs(pending.args ?? {});
    seenCalls.set(approvedSig, (seenCalls.get(approvedSig) || 0) + 1);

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
          failureStreaks.delete(pending.toolName);
          session.usage.toolCalls += 1;
          session.messages.push({ role: 'tool', toolCallId: pending.toolCallId, name: pending.toolName, content: out.text, meta: { ok: true, risk: pending.risk, durationMs, truncated: out.truncated, spillFile: out.spillFile } });
          emit({ type: 'tool_result', toolCallId: pending.toolCallId, name: pending.toolName, ok: true, risk: pending.risk, durationMs, truncated: out.truncated, spillFile: out.spillFile, result: out.text });
        } catch (error) {
          const durationMs = Date.now() - startedAt;
          const errMsg = error?.message || String(error);
          const serialized = JSON.stringify({ error: errMsg });
          recordToolFailure(failureStreaks, pending.toolName, errMsg);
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
      if (signal?.aborted) {
        session.pendingToolQueue = [];
        settleStaleToolCalls(session);
        await persist();
        const durationMs = Date.now() - turnStartedAt;
        emit({ type: 'turn_complete', status: 'cancelled', steps: 0, durationMs, usage: session.usage });
        return { session, status: 'cancelled', pendingApproval: null, assistantMessage: null, steps: 0, pendingInboxCount: pendingInboxCount(), events };
      }
      const nextTc = session.pendingToolQueue.shift();
      emit({ type: 'tool_call', toolCallId: nextTc.id, name: nextTc.name, args: nextTc.args ?? {} });
      const outcome = await executeToolCall(nextTc, seenCalls, failureStreaks);
      if (outcome.status === 'ask') {
        await persist();
        emit({ type: 'tool_approval_required', pendingApproval: session.pendingApproval });
        return { session, status: 'awaiting-approval', pendingApproval: session.pendingApproval, assistantMessage: session.messages.findLast(m => m.role === 'assistant') || null, steps: 0, pendingInboxCount: pendingInboxCount(), events };
      }
    }
    await persist();
  } else if (typeof userMessage === 'string' && userMessage.trim()) {
    const hadOpenApproval = Boolean(session.pendingApproval || session.pendingToolQueue.length);
    session.pendingApproval = null;
    session.pendingToolQueue = [];
    // Settle any unanswered tool_calls before appending the new user message so
    // providers never reject the transcript with an orphan tool_call_id error.
    if (hadOpenApproval) settleStaleToolCalls(session);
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
    activeSkills,
    agentProfile,
    customInstructions: resolvedCustomInstructions,
    attachments: resolvedAttachments,
    sessionAllowTools: session.sessionPermissions
  });

  let steps = 0;
  let overflowRetried = false;
  while (steps < stepCap) {
    if (signal?.aborted) {
      settleStaleToolCalls(session);
      await persist();
      emit({ type: 'turn_complete', status: 'cancelled', steps, durationMs: Date.now() - turnStartedAt, usage: session.usage });
      return { session, status: 'cancelled', pendingApproval: null, assistantMessage: null, steps, pendingInboxCount: pendingInboxCount(), events };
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
    emittedReasoningStatusForStep = false;
    const isLastStep = steps === stepCap;
    emit({ type: 'step_start', step: steps, maxSteps: stepCap });

    const callSystem = isLastStep
      ? system + '\n\nNote: this is the final allowed step for this turn; summarize what is complete and what remains.'
      : system;
    const compacted = compactSessionWithMeta(session.messages, 40, { maxChars: 60_000, includeSummary: true });
    if (compacted.compacted) {
      emit({
        type: 'context_compacted',
        reason: 'budget',
        beforeCount: compacted.beforeCount,
        afterCount: compacted.afterCount,
        droppedCount: compacted.droppedCount,
        clippedToolCount: compacted.clippedToolCount
      });
    }

    let response;
    const llmCallExtras = {
      ...(llmConfig.customHeaders && typeof llmConfig.customHeaders === 'object' ? { customHeaders: llmConfig.customHeaders } : {}),
      ...(llmConfig.temperature !== undefined ? { temperature: llmConfig.temperature } : {}),
      ...(llmConfig.maxTokens !== undefined ? { maxTokens: llmConfig.maxTokens } : {}),
      ...(llmConfig.timeoutMs !== undefined ? { timeoutMs: llmConfig.timeoutMs } : {})
    };
    try {
      response = await chatImpl({
        provider: llmConfig.provider,
        baseUrl: llmConfig.baseUrl,
        model: llmConfig.model,
        authMode: llmConfig.authMode,
        apiKey: llmConfig.apiKey,
        authToken: llmConfig.authToken,
        ...llmCallExtras,
        system: callSystem,
        messages: compacted.messages,
        tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
        stream: Boolean(llmConfig.stream),
        signal,
        fetchImpl,
        onEvent: emit
      });
    } catch (err) {
      if (!signal?.aborted && !overflowRetried && isContextOverflowError(err)) {
        overflowRetried = true;
        const tight = compactSessionWithMeta(session.messages, 16, {
          maxChars: 28_000,
          clipOlderToolChars: 800,
          keepRecent: 6,
          includeSummary: true
        });
        emit({
          type: 'context_compacted',
          reason: 'overflow-retry',
          beforeCount: tight.beforeCount,
          afterCount: tight.afterCount,
          droppedCount: tight.droppedCount,
          clippedToolCount: tight.clippedToolCount
        });
        response = await chatImpl({
          provider: llmConfig.provider,
          baseUrl: llmConfig.baseUrl,
          model: llmConfig.model,
          authMode: llmConfig.authMode,
          apiKey: llmConfig.apiKey,
          authToken: llmConfig.authToken,
          ...llmCallExtras,
          system: callSystem,
          messages: tight.messages,
          tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
          stream: Boolean(llmConfig.stream),
          signal,
          fetchImpl,
          onEvent: emit
        });
      } else {
        throw err;
      }
    }

    session.provider = response.provider || llmConfig.provider;
    session.model = response.model || llmConfig.model;
    session.usage.turns += 1;
    session.usage.inputTokens += response.usage?.inputTokens || 0;
    session.usage.outputTokens += response.usage?.outputTokens || 0;

    const assistantMsg = {
      role: 'assistant',
      content: response.text || '',
      ...(exposeRawReasoning && response.reasoning ? { reasoning: response.reasoning } : {}),
      ...(response.toolCalls?.length ? { toolCalls: response.toolCalls } : {}),
      createdAt: new Date().toISOString()
    };
    session.messages.push(assistantMsg);
    await persist();

    if (signal?.aborted) {
      settleStaleToolCalls(session);
      await persist();
      emit({ type: 'turn_complete', status: 'cancelled', steps, durationMs: Date.now() - turnStartedAt, usage: session.usage });
      return { session, status: 'cancelled', pendingApproval: null, assistantMessage: assistantMsg, steps, pendingInboxCount: pendingInboxCount(), events };
    }

    if (!response.toolCalls?.length) {
      const queuedCount = pendingInboxCount();
      if (queuedCount > 0) emit({ type: 'queued_input_ready', count: queuedCount });
      emit({ type: 'turn_complete', status: 'completed', steps, text: assistantMsg.content, durationMs: Date.now() - turnStartedAt, usage: session.usage });
      return { session, status: 'completed', pendingApproval: null, assistantMessage: assistantMsg, steps, pendingInboxCount: queuedCount, events };
    }

    for (let idx = 0; idx < response.toolCalls.length; idx++) {
      if (signal?.aborted) {
        settleStaleToolCalls(session);
        await persist();
        emit({ type: 'turn_complete', status: 'cancelled', steps, durationMs: Date.now() - turnStartedAt, usage: session.usage });
        return { session, status: 'cancelled', pendingApproval: null, assistantMessage: assistantMsg, steps, pendingInboxCount: pendingInboxCount(), events };
      }
      const tc = response.toolCalls[idx];
      emit({ type: 'tool_call', toolCallId: tc.id, name: tc.name, args: tc.args ?? {} });
      const outcome = await executeToolCall(tc, seenCalls, failureStreaks);
      if (outcome.status === 'ask') {
        session.pendingToolQueue = response.toolCalls.slice(idx + 1);
        await persist();
        emit({ type: 'tool_approval_required', pendingApproval: session.pendingApproval });
        return { session, status: 'awaiting-approval', pendingApproval: session.pendingApproval, assistantMessage: assistantMsg, steps, pendingInboxCount: pendingInboxCount(), events };
      }
    }
    await persist();
  }

  emit({ type: 'turn_complete', status: 'max-steps', steps, durationMs: Date.now() - turnStartedAt, usage: session.usage });
  return { session, status: 'max-steps', pendingApproval: null, assistantMessage: session.messages.at(-1) || null, steps, pendingInboxCount: pendingInboxCount(), events };
}
