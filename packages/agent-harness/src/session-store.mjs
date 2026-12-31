import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

// Atomic, private (mode 0600) session persistence for Motion Studio's built-in
// agent harness. Never persists raw API keys or bearer tokens.
// Includes OpenCode-inspired durability fields:
//   - pendingToolQueue: finishes remaining calls after an approval resumes
//   - sessionPermissions: session-scoped allow-always tool grants (write/render)
//   - inbox: queued steer/input follow-ups injected cleanly at step boundaries
//   - settleStaleToolCalls(): recovers crashed/interrupted sessions on load

const DEFAULT_SESSIONS_DIR = () => path.join(os.homedir(), '.motion-studio-sessions');
const SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{3,79}$/;

export function assertValidSessionId(id) {
  if (typeof id !== 'string' || !SESSION_ID_PATTERN.test(id)) {
    throw new Error('Invalid session id.');
  }
  return id;
}

function sessionPath(id, sessionsDir = DEFAULT_SESSIONS_DIR()) {
  const safeId = assertValidSessionId(id);
  const resolved = path.resolve(sessionsDir, safeId + '.json');
  const rel = path.relative(path.resolve(sessionsDir), resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Session path escaped sessionsDir.');
  return resolved;
}

export function normalizeSession(raw) {
  const session = raw && typeof raw === 'object' ? raw : {};
  session.schemaVersion = '1.1';
  session.provider = typeof session.provider === 'string' && session.provider.trim() ? session.provider.trim() : null;
  session.providerEntryId = typeof session.providerEntryId === 'string' && session.providerEntryId.trim() ? session.providerEntryId.trim().slice(0, 40) : null;
  session.mode = session.mode === 'plan' ? 'plan' : 'build';
  session.permissionMode = session.permissionMode === 'allow-workspace' ? 'allow-workspace' : 'ask';
  session.messages = Array.isArray(session.messages) ? session.messages : [];
  session.sessionPermissions = Array.isArray(session.sessionPermissions) ? [...new Set(session.sessionPermissions.filter(x => typeof x === 'string'))] : [];
  session.pendingToolQueue = Array.isArray(session.pendingToolQueue) ? session.pendingToolQueue : [];
  session.inbox = Array.isArray(session.inbox) ? session.inbox : [];
  session.pendingApproval = session.pendingApproval && typeof session.pendingApproval === 'object' ? session.pendingApproval : null;
  session.agentProfileId = typeof session.agentProfileId === 'string' && session.agentProfileId.trim() ? session.agentProfileId.trim().slice(0, 64) : null;
  session.customInstructions = typeof session.customInstructions === 'string' ? session.customInstructions.slice(0, 4000) : '';
  session.attachments = Array.isArray(session.attachments) ? session.attachments : [];
  const rawEngines = session.enabledEngines && typeof session.enabledEngines === 'object' ? session.enabledEngines : {};
  session.enabledEngines = {
    motionStudio: rawEngines.motionStudio !== false,
    effectcraft: rawEngines.effectcraft !== false,
    filmcraft: rawEngines.filmcraft !== false,
    blender: rawEngines.blender !== false,
    sculta: rawEngines.sculta === true
  };
  session.usage = session.usage || { inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0 };
  return session;
}

// Crash recovery modeled after OpenCode's settleStaleToolCalls(): if the app
// exited mid-tool-call, record synthetic error tool replies so subsequent LLM
// turns never fail with orphaned tool_use/tool_calls IDs.
export function settleStaleToolCalls(session) {
  normalizeSession(session);
  const repliedIds = new Set();
  for (const msg of session.messages) {
    if (msg?.role === 'tool' && msg.toolCallId) repliedIds.add(msg.toolCallId);
  }
  const pendingId = session.pendingApproval?.toolCallId || null;
  const queuedIds = new Set(session.pendingToolQueue.map(tc => tc?.id).filter(Boolean));
  let settled = 0;

  for (let i = 0; i < session.messages.length; i++) {
    const msg = session.messages[i];
    if (msg?.role !== 'assistant' || !Array.isArray(msg.toolCalls) || !msg.toolCalls.length) continue;
    const isLastAssistant = i === session.messages.length - 1 || !session.messages.slice(i + 1).some(m => m?.role === 'assistant');
    const missing = msg.toolCalls.filter(tc => {
      if (!tc?.id || repliedIds.has(tc.id)) return false;
      if (isLastAssistant && (tc.id === pendingId || queuedIds.has(tc.id))) return false;
      return true;
    });
    if (!missing.length) continue;
    const inserts = missing.map(tc => {
      repliedIds.add(tc.id);
      settled += 1;
      return {
        role: 'tool',
        toolCallId: tc.id,
        name: tc.name || 'unknown',
        content: JSON.stringify({ error: 'Tool call was interrupted before completing.' }),
        meta: { ok: false, interrupted: true, settledAt: new Date().toISOString() }
      };
    });
    let insertAt = i + 1;
    while (insertAt < session.messages.length && session.messages[insertAt]?.role === 'tool') insertAt += 1;
    session.messages.splice(insertAt, 0, ...inserts);
    i += inserts.length;
  }
  return settled;
}

export async function createSession({
  title = 'New Motion Studio Chat',
  mode = 'build',
  permissionMode = 'ask',
  projectId = null,
  provider = null,
  providerEntryId = null,
  model = null,
  sessionsDir = DEFAULT_SESSIONS_DIR()
} = {}) {
  const now = new Date().toISOString();
  const session = normalizeSession({
    schemaVersion: '1.1',
    id: 'sess-' + randomUUID().slice(0, 12),
    title: String(title || 'New Chat').trim().slice(0, 120),
    mode: mode === 'plan' ? 'plan' : 'build',
    permissionMode: permissionMode === 'allow-workspace' ? 'allow-workspace' : 'ask',
    projectId: typeof projectId === 'string' && projectId.trim() ? projectId.trim() : null,
    provider: typeof provider === 'string' ? provider : null,
    providerEntryId: typeof providerEntryId === 'string' ? providerEntryId : null,
    model: typeof model === 'string' ? model : null,
    messages: [],
    pendingApproval: null,
    pendingToolQueue: [],
    sessionPermissions: [],
    inbox: [],
    usage: { inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0 },
    createdAt: now,
    updatedAt: now
  });
  await saveSession(session, { sessionsDir });
  return session;
}

export async function loadSession(id, { sessionsDir = DEFAULT_SESSIONS_DIR() } = {}) {
  const raw = await readFile(sessionPath(id, sessionsDir), 'utf8');
  const session = normalizeSession(JSON.parse(raw));
  if (settleStaleToolCalls(session) > 0) {
    await saveSession(session, { sessionsDir });
  }
  return session;
}

export async function saveSession(session, { sessionsDir = DEFAULT_SESSIONS_DIR() } = {}) {
  const file = sessionPath(session?.id, sessionsDir);
  await mkdir(sessionsDir, { recursive: true, mode: 0o700 });
  const updated = { ...normalizeSession(session), updatedAt: new Date().toISOString() };
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8);
  await writeFile(tmp, JSON.stringify(updated, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, file);
  await chmod(file, 0o600).catch(() => {});
  return updated;
}

export async function listSessions({ sessionsDir = DEFAULT_SESSIONS_DIR() } = {}) {
  const entries = await readdir(sessionsDir, { withFileTypes: true }).catch(() => []);
  const items = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const data = normalizeSession(JSON.parse(await readFile(path.join(sessionsDir, entry.name), 'utf8')));
      if (!data.id) continue;
      items.push({
        id: data.id,
        title: data.title,
        mode: data.mode,
        permissionMode: data.permissionMode,
        projectId: data.projectId ?? null,
        provider: data.provider ?? null,
        model: data.model ?? null,
        messageCount: data.messages.length,
        hasPendingApproval: Boolean(data.pendingApproval),
        sessionPermissions: data.sessionPermissions,
        usage: data.usage,
        updatedAt: data.updatedAt,
        createdAt: data.createdAt
      });
    } catch {}
  }
  return items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

export async function deleteSession(id, { sessionsDir = DEFAULT_SESSIONS_DIR() } = {}) {
  await rm(sessionPath(id, sessionsDir), { force: true });
  return { deleted: true, id };
}

export async function forkSession(id, { title = null, sessionsDir = DEFAULT_SESSIONS_DIR() } = {}) {
  const source = await loadSession(id, { sessionsDir });
  const copy = await createSession({
    title: title || (source.title + ' (fork)').slice(0, 120),
    mode: source.mode,
    permissionMode: source.permissionMode,
    projectId: source.projectId,
    provider: source.provider,
    model: source.model,
    sessionsDir
  });
  copy.messages = structuredClone(source.messages || []);
  copy.sessionPermissions = structuredClone(source.sessionPermissions || []);
  copy.usage = structuredClone(source.usage || { inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0 });
  return saveSession(copy, { sessionsDir });
}

export async function enqueueInbox(id, { text, delivery = 'steer', sessionsDir = DEFAULT_SESSIONS_DIR() } = {}) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Inbox message text is required.');
  const session = await loadSession(id, { sessionsDir });
  const entry = {
    id: 'inb-' + randomUUID().slice(0, 8),
    delivery: delivery === 'input' ? 'input' : 'steer',
    text: text.trim().slice(0, 4000),
    createdAt: new Date().toISOString()
  };
  session.inbox.push(entry);
  await saveSession(session, { sessionsDir });
  return { entry, count: session.inbox.length };
}

export function buildCompactionSummary(droppedMessages) {
  const list = Array.isArray(droppedMessages) ? droppedMessages : [];
  if (!list.length) return '';
  const userTopics = [];
  const toolCounts = new Map();
  let errorCount = 0;

  for (const msg of list) {
    if (msg?.role === 'user' && !msg?.meta?.compacted) {
      const text = String(msg.content || '').replace(/\s+/g, ' ').trim();
      if (text) userTopics.push(text.length > 88 ? text.slice(0, 87) + '…' : text);
    } else if (msg?.role === 'tool') {
      const name = String(msg.name || 'tool');
      const entry = toolCounts.get(name) || { ok: 0, err: 0 };
      if (msg.meta?.ok === false) { entry.err += 1; errorCount += 1; }
      else entry.ok += 1;
      toolCounts.set(name, entry);
    }
  }

  const parts = [`[context-compacted] Summarized ${list.length} earlier message(s) to preserve context budget.`];
  if (userTopics.length) {
    const shown = userTopics.slice(-6);
    parts.push(`Earlier requests: ${shown.map(t => `"${t}"`).join('; ')}${userTopics.length > shown.length ? ` (+${userTopics.length - shown.length} older)` : ''}.`);
  }
  if (toolCounts.size) {
    const summaryTools = [...toolCounts.entries()]
      .sort((a, b) => (b[1].ok + b[1].err) - (a[1].ok + a[1].err))
      .slice(0, 10)
      .map(([name, c]) => c.err ? `${name}(${c.ok} ok/${c.err} err)` : `${name}(${c.ok})`);
    parts.push(`Tools run earlier: ${summaryTools.join(', ')}.`);
  }
  if (errorCount) {
    parts.push(`Earlier tool errors/denials seen: ${errorCount}. Re-verify state before claiming completion.`);
  }
  return parts.join(' ');
}

// Cache-aware progressive compaction (OpenCode split-context pattern):
// 1. Clips oversized older tool outputs while keeping recent messages intact.
// 2. Enforces both maxMessages and maxChars budgets by dropping middle turns.
// 3. Keeps assistant.toolCalls <-> tool pairs intact at both head and tail.
// 4. Optionally emits a grounded [context-compacted] summary of dropped turns.
export function compactSessionWithMeta(
  messages,
  maxMessages = 40,
  { clipOlderToolChars = 1600, maxChars = 60_000, keepRecent = 10, includeSummary = false } = {}
) {
  if (!Array.isArray(messages) || !messages.length) {
    return { messages: [], beforeCount: 0, afterCount: 0, droppedCount: 0, clippedToolCount: 0, compacted: false, summary: '' };
  }
  const msgChars = m => String(m?.content || '').length + (Array.isArray(m?.toolCalls) ? JSON.stringify(m.toolCalls).length : 0);
  const totalChars = messages.reduce((sum, m) => sum + msgChars(m), 0);
  if (messages.length <= maxMessages && totalChars < maxChars) {
    return { messages, beforeCount: messages.length, afterCount: messages.length, droppedCount: 0, clippedToolCount: 0, compacted: false, summary: '' };
  }

  let headEnd = 1;
  if (messages[0]?.role === 'assistant' && Array.isArray(messages[0].toolCalls) && messages[0].toolCalls.length) {
    while (headEnd < messages.length && messages[headEnd]?.role === 'tool') headEnd += 1;
  }
  const recentCut = Math.max(headEnd, messages.length - Math.max(2, keepRecent));
  let clippedToolCount = 0;
  const clipped = messages.map((msg, idx) => {
    if (idx < headEnd || idx >= recentCut || msg?.role !== 'tool') return msg;
    const text = String(msg.content || '');
    if (text.length <= clipOlderToolChars) return msg;
    clippedToolCount += 1;
    return {
      ...msg,
      content: text.slice(0, clipOlderToolChars) + '\n… [compacted earlier tool output]'
    };
  });

  const clippedTotal = clipped.reduce((sum, m) => sum + msgChars(m), 0);
  if (clipped.length <= maxMessages && clippedTotal < maxChars) {
    return {
      messages: clipped,
      beforeCount: messages.length,
      afterCount: clipped.length,
      droppedCount: 0,
      clippedToolCount,
      compacted: clippedToolCount > 0,
      summary: ''
    };
  }

  const head = clipped.slice(0, headEnd);
  let start = Math.max(headEnd, clipped.length - Math.max(2, maxMessages - headEnd - (includeSummary ? 1 : 0)));
  while (start < clipped.length && clipped[start]?.role === 'tool') start += 1;

  // If still over maxChars budget, advance tail start safely without splitting tool pairs.
  const headChars = head.reduce((sum, m) => sum + msgChars(m), 0);
  let tailChars = clipped.slice(start).reduce((sum, m) => sum + msgChars(m), 0);
  while (start < clipped.length - 1 && headChars + tailChars > maxChars) {
    let next = start + 1;
    while (next < clipped.length && clipped[next]?.role === 'tool') next += 1;
    if (next >= clipped.length) break;
    tailChars = clipped.slice(next).reduce((sum, m) => sum + msgChars(m), 0);
    start = next;
  }

  const dropped = clipped.slice(headEnd, start);
  const tail = clipped.slice(start);
  const summary = includeSummary && dropped.length > 0 ? buildCompactionSummary(dropped) : '';
  const compactedMessages = summary
    ? [...head, { role: 'user', content: summary, meta: { compacted: true, droppedCount: dropped.length } }, ...tail]
    : [...head, ...tail];

  return {
    messages: compactedMessages,
    beforeCount: messages.length,
    afterCount: compactedMessages.length,
    droppedCount: dropped.length,
    clippedToolCount,
    compacted: dropped.length > 0 || clippedToolCount > 0,
    summary
  };
}

export function compactSessionMessages(messages, maxMessages = 40, opts = {}) {
  return compactSessionWithMeta(messages, maxMessages, opts).messages;
}
