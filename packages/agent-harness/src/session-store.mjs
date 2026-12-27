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
  session.mode = session.mode === 'plan' ? 'plan' : 'build';
  session.permissionMode = session.permissionMode === 'allow-workspace' ? 'allow-workspace' : 'ask';
  session.messages = Array.isArray(session.messages) ? session.messages : [];
  session.sessionPermissions = Array.isArray(session.sessionPermissions) ? [...new Set(session.sessionPermissions.filter(x => typeof x === 'string'))] : [];
  session.pendingToolQueue = Array.isArray(session.pendingToolQueue) ? session.pendingToolQueue : [];
  session.inbox = Array.isArray(session.inbox) ? session.inbox : [];
  session.pendingApproval = session.pendingApproval && typeof session.pendingApproval === 'object' ? session.pendingApproval : null;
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

// Cache-aware progressive compaction: first clips oversized older tool outputs
// while keeping recent messages intact, then drops middle turns without ever
// splitting an assistant toolCalls message from its matching tool results.
export function compactSessionMessages(messages, maxMessages = 40, { clipOlderToolChars = 1600 } = {}) {
  if (!Array.isArray(messages) || !messages.length) return [];
  const totalChars = messages.reduce((sum, m) => sum + String(m?.content || '').length, 0);
  if (messages.length <= maxMessages && totalChars < 60_000) return messages;

  const recentCut = Math.max(1, messages.length - 10);
  const clipped = messages.map((msg, idx) => {
    if (idx === 0 || idx >= recentCut || msg?.role !== 'tool') return msg;
    const text = String(msg.content || '');
    if (text.length <= clipOlderToolChars) return msg;
    return {
      ...msg,
      content: text.slice(0, clipOlderToolChars) + '\n... [compacted earlier tool output]'
    };
  });

  if (clipped.length <= maxMessages) return clipped;
  const head = clipped.slice(0, 1);
  let start = clipped.length - (maxMessages - 1);
  while (start < clipped.length && clipped[start]?.role === 'tool') start += 1;
  return [...head, ...clipped.slice(start)];
}
